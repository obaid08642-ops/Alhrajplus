import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, useNavigate as rawUseNavigate } from "react-router-dom";
import api from "@/lib/api";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { useFeatureFlag as rawUseFeatureFlag } from "@/contexts/FeatureFlagsContext";
import { Heart, ListIcon, LogOut, Star, Edit3, Trash2, Gift, Copy, Award, Settings, Info, FileText, Mail, Shield, ChevronLeft, Wallet, Coins, Globe, Smartphone, Apple, Download as DownloadIcon, Tag, Bell, Package, CheckCircle2, CalendarDays, PhoneOff, Bookmark, User, Users, Sparkles, Car, EyeOff, LayoutDashboard, Flag, CalendarClock } from "lucide-react";
import { detectPlatform as rawDetectPlatform, storeUrlFor as rawStoreUrlFor, STORE_URLS as RAW_STORE_URLS } from "@/lib/platform";
import { adminMfaEnrollmentRequired as rawAdminMfaEnrollmentRequired, canAccessAdmin as rawCanAccessAdmin } from "@/lib/accessControl";
import { fill as rawFill } from "@/lib/coinsEconomy";
import { listingStatusLabelAr, listingStatusTone } from "@/lib/displayNameGate";
import ListingCard from "@/components/listings/ListingCard";
import LocationPicker from "@/components/LocationPicker";
import {
    selectionToIds as rawSelectionToIds, selectionNames as rawSelectionNames, selectionPathLabel as rawSelectionPathLabel,
    fetchSelectionById as rawFetchSelectionById, resolveLegacySelection as rawResolveLegacySelection,
} from "@/lib/locationSelection";
import { toast } from "sonner";
const FeatureBoostDialog = lazy(() => import("@/components/FeatureBoostDialog"));
const KycPanel = lazy(() => import("@/components/account/KycPanel"));
import { PriceAlertsPanel, ReferralLeaderboard, VoiceCallHistoryPanel, StorefrontSettingsForm, ResendVerificationButton, AiAssistantHistoryPanel } from "@/components/account/AccountPanels";
import { confirmDialog as rawConfirmDialog, promptDialog as rawPromptDialog } from "@/lib/appDialog";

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
function cleanListing(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; try { out.slug = safeKey(raw.slug); } catch (_) { out.slug = ""; } try { out.title = safeStr(raw.title, 500); } catch (_) { out.title = ""; } try { out.description = safeStr(raw.description, 10000); } catch (_) { out.description = ""; } try { out.city = safeStr(raw.city, 100); } catch (_) { out.city = ""; } try { out.district = safeStr(raw.district, 100); } catch (_) { out.district = ""; } try { out.category = safeKey(raw.category); } catch (_) { out.category = ""; } try { out.subcategory = safeKey(raw.subcategory); } catch (_) { out.subcategory = ""; } try { out.status = safeKey(raw.status); } catch (_) { out.status = ""; } try { out.listing_format = safeKey(raw.listing_format); } catch (_) { out.listing_format = ""; } try { out.seller_type = safeKey(raw.seller_type); } catch (_) { out.seller_type = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.currency = safeCurrency(raw.currency); } catch (_) { out.currency = ""; } try { out.currency_code = safeCurrency(raw.currency_code); } catch (_) { out.currency_code = ""; } try { out.user_id = safeId(raw.user_id); } catch (_) { out.user_id = null; } try { if ("price" in raw) out.price = safeNum(raw.price); } catch (_) { delete out.price; } try { out.images = cleanImages(raw.images); } catch (_) { out.images = []; } try { out.videos = cleanImages(raw.videos); } catch (_) { out.videos = []; } try { out.lat = safeLat(raw.lat); } catch (_) { out.lat = null; } try { out.lng = safeLng(raw.lng); } catch (_) { out.lng = null; } try { out.views = safeInt(raw.views); } catch (_) { out.views = 0; } try { out.is_boosted = raw.is_boosted === true; } catch (_) { out.is_boosted = false; } try { out.is_auction = raw.is_auction === true; } catch (_) { out.is_auction = false; } try { out.show_phone = raw.show_phone !== false; } catch (_) { out.show_phone = true; } try { out.contact_phone = safePhone(raw.contact_phone); } catch (_) { out.contact_phone = ""; } try { out.seller = cleanSeller(raw.seller); } catch (_) { out.seller = null; } try { const cf = isObj(raw.custom_fields) ? (safeDeep(raw.custom_fields) || {}) : {}; if ("model_3d_url" in cf) cf.model_3d_url = safeUrl(raw.custom_fields.model_3d_url); if ("company_name" in cf) cf.company_name = safeStr(raw.custom_fields.company_name, 200); out.custom_fields = cf; } catch (_) { out.custom_fields = {}; } try { if ("created_at" in raw) out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } try { if ("expires_at" in raw) out.expires_at = safeDateTime(raw.expires_at); } catch (_) { out.expires_at = null; } try { if ("confirmed_available_at" in raw) out.confirmed_available_at = safeDateTime(raw.confirmed_available_at); } catch (_) { out.confirmed_available_at = null; } return out; }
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
function useAuth() { let r = {}; try { const v = rawUseAuth(); if (isObj(v)) r = v; } catch (_) {} let user = null, loading = false; try { user = cleanUser(r.user); } catch (_) {} try { loading = r.loading === true; } catch (_) {} const logout = async (...a) => { try { if (typeof r.logout === "function") return await r.logout(...a); } catch (_) {} return undefined; }; const updateUser = (patch) => { try { if (typeof r.updateUser === "function") return r.updateUser(isObj(patch) ? (safeDeep(patch) || {}) : patch); } catch (_) {} return undefined; }; return { user, loading, logout, updateUser }; }
function useCountry() { let r = {}; try { const v = rawUseCountry(); if (isObj(v)) r = v; } catch (_) {} let country = ""; try { country = safeCountry(r.country); } catch (_) {} const setCountry = (v) => { const c = safeCountry(v); if (!c) return; try { if (typeof r.setCountry === "function") r.setCountry(c); } catch (_) {} }; const openPicker = (...a) => { try { if (typeof r.openPicker === "function") return r.openPicker(...a); } catch (_) {} return undefined; }; return { country, setCountry, openPicker }; }

function useFeatureFlag(name) { try { return rawUseFeatureFlag(safeKey(name)) === true; } catch (_) { return false; } }
function useNavigate() { let raw = null; try { raw = rawUseNavigate(); } catch (_) {} return (to, opts) => { const path = safeInternalPath(to); if (!path || typeof raw !== "function") return; try { raw(path, isObj(opts) ? { replace: opts.replace === true } : undefined); } catch (_) {} }; }
function canAccessAdmin(user) { try { return rawCanAccessAdmin(cleanUser(user)) === true; } catch (_) { return false; } }
function adminMfaEnrollmentRequired(user) { try { return rawAdminMfaEnrollmentRequired(cleanUser(user)) === true; } catch (_) { return false; } }
function fill(template, vars) { const cleanVars = {}; try { if (isObj(vars)) for (const k of Object.keys(vars).slice(0, 20)) { const key = safeKey(k); if (!key) continue; const v = vars[k]; cleanVars[key] = typeof v === "number" && Number.isFinite(v) ? Math.max(-1e15, Math.min(v, 1e15)) : safeStr(v, 200); } } catch (_) {} try { return safeStr(rawFill(safeStr(template, 1000), cleanVars), 1000); } catch (_) { return safeStr(template, 1000); } }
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
function cleanReferral(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.code = /^[A-Za-z0-9_-]{1,64}$/.test(typeof raw.code === "string" ? raw.code : "") && raw.code !== "__proto__" ? raw.code : ""; } catch (_) { out.code = ""; } try { out.badge = safeStr(raw.badge, 100); } catch (_) { out.badge = ""; } try { out.invited_count = safeInt(raw.invited_count); } catch (_) { out.invited_count = 0; } try { out.next_milestone = safeInt(raw.next_milestone); } catch (_) { out.next_milestone = 0; } return out; }
function cleanCoins(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; for (const k of ["balance","pending_coins","expiring_soon_amount"]) { try { out[k] = safeNum(raw[k]); } catch (_) { out[k] = 0; } } try { out.level = Math.min(4, Math.max(1, safeInt(raw.level, 4) || 1)); } catch (_) { out.level = 1; } return out; }
function cleanStats(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; for (const k of ["total_listings","active_listings","favorites_count"]) { try { out[k] = safeInt(raw[k]); } catch (_) { out[k] = 0; } } try { out.joined_at = safeDateTime(raw.joined_at); } catch (_) { out.joined_at = null; } return out; }
function cleanVerification(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.tier = ["identity","contact","none"].includes(raw.tier) ? raw.tier : ""; } catch (_) { out.tier = ""; } try { out.identity_expired = raw.identity_expired === true; } catch (_) { out.identity_expired = false; } try { out.identity_expires_at = safeDateTime(raw.identity_expires_at); } catch (_) { out.identity_expires_at = null; } return out; }
function cleanBoostProduct(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id) || safeKey(raw.key); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; try { if ("price" in raw) out.price = safeNum(raw.price); } catch (_) {} try { if ("cost" in raw) out.cost = safeNum(raw.cost); } catch (_) {} try { if ("coins" in raw) out.coins = safeNum(raw.coins); } catch (_) {} return out; }
function cleanOffer(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; try { out.listing_id = safeId(raw.listing_id); } catch (_) { out.listing_id = null; } try { out.amount = safeNum(raw.amount); } catch (_) { out.amount = 0; } try { out.currency = safeCurrency(raw.currency); } catch (_) { out.currency = ""; } try { out.status = ["pending","accepted","rejected","expired","countered"].includes(raw.status) ? raw.status : "pending"; } catch (_) { out.status = "pending"; } try { out.is_seller = raw.is_seller === true; } catch (_) { out.is_seller = false; } try { out.expires_at = safeDateTime(raw.expires_at); } catch (_) { out.expires_at = null; } try { out.listing = cleanListing(raw.listing); } catch (_) { out.listing = null; } if (out.listing && !out.listing_id) out.listing_id = out.listing.id; return out; }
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
        <div className="bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-emerald-900/20 dark:to-teal-900/20 rounded-3xl p-5 border-2 border-emerald-300/40 mb-6">
            <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-white/80 dark:bg-black/30 flex items-center justify-center text-2xl shadow-sm">{current.flag}</div>
                <div className="flex-1 min-w-0">
                    <div className="font-arabic font-black text-base text-[var(--text)] flex items-center gap-1.5">
                        <Globe className="w-4 h-4 text-emerald-600" /> {tr("الدولة الحالية")}
                    </div>
                    <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{tr("كل الإعلانات والستوريز والمزادات ستظهر لهذه الدولة فقط")}</div>
                </div>
                <button data-testid="profile-change-country-btn" onClick={() => setOpen((o) => o !== true)} className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-full font-arabic font-black text-sm">
                    {current.name_ar}
                </button>
            </div>
            {open === true && (
                <div className="mt-3 grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {COUNTRIES.map((c) => (
                        <button
                            key={c.code}
                            data-testid={`profile-country-pick-${c.code}`}
                            onClick={() => { if (COUNTRIES.some((x) => x.code === c.code)) setCountry(c.code); setOpen(false); }}
                            className={`rounded-xl py-2 px-2 flex flex-col items-center gap-1 border-2 transition-all ${safeCountryCode === c.code ? "border-emerald-500 bg-emerald-100 dark:bg-emerald-900/30" : "border-[var(--border)] bg-[var(--surface)] hover:border-emerald-400"}`}
                        >
                            <span className="text-2xl">{c.flag}</span>
                            <span className="text-[11px] font-arabic font-bold text-[var(--text)]">{c.name_ar}</span>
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
        <div className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)] mb-6" data-testid="profile-location-card">
            <div className="font-arabic font-black text-base text-[var(--text)] mb-1">{tr("مدينتك")}</div>
            <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-3">
                {tr("تُستخدم لاقتراح موقع إعلاناتك الجديدة وعرض القريب منك.")}
                {Object.keys(safeSelection).length > 0 && <> {selectionPathLabel(safeSelection, lang)}</>}
            </p>
            <LocationPicker country={cc} value={safeSelection} onChange={(v) => setSelection(cleanSelection(v))} />
            <div className="flex gap-2 mt-3">
                <button type="button" data-testid="profile-location-save" onClick={save} disabled={safeBusy || !safeSelection.adm2} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-sm font-arabic font-bold disabled:opacity-50">
                    {safeBusy ? "..." : tr("حفظ المدينة")}
                </button>
                {(user.city || Object.keys(safeSelection).length > 0) && (
                    <button type="button" data-testid="profile-location-clear" onClick={clear} disabled={safeBusy} className="rounded-full px-4 py-2 text-sm font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)] disabled:opacity-50">
                        {tr("مسح")}
                    </button>
                )}
            </div>
        </div>
    );
}

export default function ProfilePage() {
    const { user, loading, logout, updateUser } = useAuth();
    const { t, tr } = useI18n();
    const nav = useNavigate();
    const [tab, setTab] = useState("listings");
    const [myListings, setMyListings] = useState([]);
    const [favorites, setFavorites] = useState([]);
    const [referral, setReferral] = useState(null);
    const [coins, setCoins] = useState(null);
    const [stats, setStats] = useState(null);
    const [verification, setVerification] = useState(null);
    const [offers, setOffers] = useState([]);
    const [offerBusy, setOfferBusy] = useState("");
    const [boostProducts, setBoostProducts] = useState([]);
    const [boostListing, setBoostListing] = useState(null);
    const [boostMessage, setBoostMessage] = useState("");
    const isAdmin = canAccessAdmin(user);
    const adminMfaRequired = adminMfaEnrollmentRequired(user);
    const safeTab = ["listings","favorites","offers"].includes(tab) ? tab : "listings";
    const safeMyListings = cleanListings(myListings);
    const safeFavorites = cleanListings(favorites);
    const safeReferral = cleanReferral(referral);
    const safeCoins = cleanCoins(coins);
    const safeStats = cleanStats(stats);
    const safeVerification = cleanVerification(verification);
    const safeOffers = cleanOffers(offers);
    const safeBoostProducts = cleanList(boostProducts, cleanBoostProduct, 50);
    const safeBoostListing = cleanListing(boostListing);
    const safeBoostMessage = safeStr(boostMessage, 300);
    const actionBusyRef = useRef(new Set());
    const claimAction = (key) => { if (actionBusyRef.current.has(key)) return false; actionBusyRef.current.add(key); return true; };
    const releaseAction = (key) => { actionBusyRef.current.delete(key); };

    useEffect(() => {
        if (!user) return;
        api.get("/listings/me/mine").then(({ data }) => setMyListings(cleanListings(itemsOf(data)))).catch(() => setMyListings([]));
        api.get("/favorites").then(({ data }) => setFavorites(cleanListings(itemsOf(data)))).catch(() => setFavorites([]));
        api.get("/referral/me").then(({ data }) => setReferral(cleanReferral(data))).catch(() => setReferral(null));
        api.get("/coins/me").then(({ data }) => setCoins(cleanCoins(data))).catch(() => setCoins(null));
        api.get("/economy/config").then(({ data }) => { setBoostProducts(cleanList(isObj(data) ? data.boost_products : [], cleanBoostProduct, 50)); }).catch(() => setBoostProducts([]));
        api.get("/auth/me/stats").then(({ data }) => setStats(cleanStats(data))).catch(() => {});
        api.get("/users/me/verification").then(({ data }) => setVerification(cleanVerification(data))).catch(() => setVerification(null));
        api.get("/offers/mine").then(({ data }) => setOffers(cleanOffers(itemsOf(data)))).catch(() => setOffers([]));
    }, [user]);

    // Feature flow: quote dialog discloses the final price (incl. any
    // scarcity markup) and confirms with expected_cost before charging.
    const handleBoostDone = async () => {
        try {
            const [listingResponse, coinsResponse] = await Promise.all([api.get("/listings/me/mine"), api.get("/coins/me")]);
            setMyListings(cleanListings(itemsOf(listingResponse && listingResponse.data)));
            setCoins(cleanCoins(coinsResponse && coinsResponse.data));
        } catch (_) {}
        setBoostMessage(tr("تم ترويج الإعلان بنجاح"));
    };

    const unboostListing = async (l) => {
        const listing = cleanListing(l);
        if (!listing || !claimAction(`unboost:${listing.id}`)) return;
        try {
            if (!await confirmDialog(tr("إلغاء الترويج"))) return;
            await api.delete(`/listings/${listing.id}/boost`);
            setMyListings((rows) => cleanListings(rows).map((x) => x.id === listing.id ? { ...x, is_boosted: false } : x));
            setBoostMessage(tr("تم إلغاء الترويج"));
        } catch (_) { setBoostMessage(tr("تعذر تنفيذ الإجراء")); }
        finally { releaseAction(`unboost:${listing.id}`); }
    };

    const togglePhoneVisibility = async () => {
        if (!user || !claimAction("phone-visibility")) return;
        try {
            const next = !(user.show_phone ?? true);
            await api.put("/auth/me", { show_phone: next });
            updateUser({ show_phone: next });
        } catch (_) {}
        finally { releaseAction("phone-visibility"); }
    };

    const decideOffer = async (offer, action) => {
        const clean = cleanOffer(offer);
        if (!clean || !["accept","reject","counter"].includes(action)) return;
        if (offerBusy === clean.id || !claimAction(`offer:${clean.id}`)) return;
        let counter_amount;
        try {
            if (action === "counter") {
                const entered = await promptDialog(tr("أدخل قيمة العرض المضاد"), clean.amount ? String(clean.amount) : "");
                counter_amount = safeNum(strictPrice(entered));
                if (!counter_amount) return;
            }
            setOfferBusy(clean.id);
            await api.patch(`/listing-offers/${clean.id}`, { action, counter_amount });
            setOffers((items) => cleanOffers(items).map((item) => item.id === clean.id ? { ...item, status: action === "accept" ? "accepted" : action === "reject" ? "rejected" : "countered", amount: counter_amount || item.amount } : item));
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

    if (loading === true) return <div className="p-10 text-center font-arabic">{t("loading")}</div>;

    // Guest profile = mobile ProfileScreen guest view (parity decision):
    // welcome + login/register instead of redirecting to /login.
    if (!user) return (
        <div data-testid="profile-guest" className="max-w-5xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <div className="bg-[var(--surface)] rounded-3xl p-5 sm:p-8 border border-[var(--border)] text-center">
                <div className="w-16 h-16 sm:w-20 sm:h-20 mx-auto rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center">
                    <User className="w-8 h-8 sm:w-9 sm:h-9" />
                </div>
                <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] mt-4">{tr("مرحباً بك في شاري")}</h1>
                <p className="text-sm text-[var(--text-muted)] font-arabic-body mt-2">{tr("سجّل دخولك لإدارة إعلاناتك ومحفظتك")}</p>
                <div className="flex items-center justify-center gap-2.5 mt-4">
                    <Link to={`/login?returnTo=${encodeURIComponent("/profile")}`} data-testid="profile-guest-login-btn" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("تسجيل الدخول")}</Link>
                    <Link to={`/register?returnTo=${encodeURIComponent("/profile")}`} data-testid="profile-guest-register-btn" className="inline-block border border-[var(--border)] text-[var(--text)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("حساب جديد")}</Link>
                </div>
            </div>
        </div>
    );

    return (
        <div className="max-w-5xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <div className="bg-[var(--surface)] rounded-3xl p-5 sm:p-8 border border-[var(--border)] mb-6">
                <div className="flex items-center gap-4">
                    <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center font-black text-2xl sm:text-3xl font-arabic">
                        {safeStr(user.name, 200)[0] || ""}
                    </div>
                    <div className="flex-1">
                        <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] flex items-center gap-2">
                            {user.name}
                            {user.verified && <Star className="w-5 h-5 fill-[var(--primary)] text-[var(--primary)]" />}
                        </h1>
                        <p className="text-sm text-[var(--text-muted)] font-arabic-body">{user.email}</p>
                        <PhoneEditor user={user} onUpdated={updateUser} />
                        {safeStats && (
                            <div className="flex flex-wrap gap-3 mt-2 text-[11px] font-latin" data-testid="profile-stats">
                                <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><Package className="w-3.5 h-3.5" /> {safeStats.total_listings} {tr("إعلان")}</span>
                                <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> {safeStats.active_listings} {tr("نشط")}</span>
                                <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><Heart className="w-3.5 h-3.5" /> {safeStats.favorites_count}</span>
                                {safeStats.joined_at && (
                                    <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><CalendarDays className="w-3.5 h-3.5" /> {tr("انضم في")} {new Date(safeStats.joined_at).toLocaleDateString()}</span>
                                )}
                            </div>
                        )}
                        <button onClick={togglePhoneVisibility} className="mt-2 text-[11px] font-arabic-body text-[var(--primary)] hover:underline" data-testid="toggle-phone-visibility">
                            <span className="inline-flex items-center gap-1">{user.show_phone === false ? <><PhoneOff className="w-3.5 h-3.5" /> {tr("الجوال مخفي - إظهار")}</> : <><Smartphone className="w-3.5 h-3.5" /> {tr("الجوال ظاهر - إخفاء")}</>}</span>
                        </button>
                    </div>
                    <button data-testid="profile-logout" onClick={async () => { if (!claimAction("logout")) return; try { await logout(); nav("/"); } finally { releaseAction("logout"); } }} className="hidden sm:flex items-center gap-2 px-4 py-2 rounded-full bg-red-50 dark:bg-red-900/20 text-red-600 font-bold text-sm font-arabic">
                        <LogOut className="w-4 h-4" /> {t("logout")}
                    </button>
                </div>
                <div className="mt-5 grid grid-cols-3 gap-3 text-center">
                    <Stat label={tr("إعلاناتي")} value={safeMyListings.length} />
                    <Stat label={tr("المفضلة")} value={safeFavorites.length} />
                    {isObj(user.seller_trust) && user.seller_trust.score > 0 && <Stat label={tr("درجة الموثوقية")} value={user.seller_trust.score} />}
                </div>
            </div>

            {safeVerification && (
                <div data-testid="profile-verification-card" className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)] mb-6 flex items-center gap-3">
                    <Shield className="w-6 h-6 text-[var(--primary)]" />
                    <div className="flex-1">
                        <h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("مستوى التوثيق")}</h3>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {safeVerification.tier === "identity" ? tr("هوية موثّقة") : safeVerification.tier === "contact" ? tr("جوال موثّق") : tr("غير موثّق")}
                            {safeVerification.identity_expired ? ` · ${tr("انتهى توثيق الهوية")}` : safeVerification.identity_expires_at ? ` · ${tr("توثيق الهوية سارٍ حتى")} ${new Date(safeVerification.identity_expires_at).toLocaleDateString()}` : ""}
                        </p>
                    </div>
                </div>
            )}

            <Suspense fallback={null}><KycPanel /></Suspense>

            {/* Referral Card */}
            {safeReferral && (
                <div className="bg-gradient-to-br from-[var(--primary)]/10 to-[var(--accent)]/10 rounded-3xl p-5 border border-[var(--primary)]/30 mb-6">
                    <div className="flex items-center gap-2 mb-3">
                        <Gift className="w-5 h-5 text-[var(--primary)]" />
                        <h3 className="font-arabic font-black text-base text-[var(--text)]">{t("referral_program")}</h3>
                        {safeReferral.badge && <span className="ms-auto text-xs font-bold text-[var(--accent)] font-arabic">{safeReferral.badge}</span>}
                    </div>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-3">{tr("ادعُ أصدقاءك واحصل على شارات موثّقة مجاناً")}</p>
                    <div className="flex items-center gap-2">
                        <div className="flex-1 bg-[var(--surface)] rounded-xl px-3 py-2 border border-[var(--border)] flex items-center justify-between">
                            <span className="font-mono font-black text-sm text-[var(--primary)]">{safeReferral.code}</span>
                            <span className="text-xs text-[var(--text-muted)] font-arabic-body">{safeReferral.invited_count} {tr("مدعو")}</span>
                        </div>
                        <button data-testid="copy-referral-btn" onClick={async () => {
                            const origin = typeof window !== "undefined" && window.location ? safeUrl(window.location.origin) : ""; const link = origin && safeReferral.code ? `${origin}/register?ref=${encodeURIComponent(safeReferral.code)}` : ""; if (!link) throw new Error("referral unavailable");
                            try {
                                if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
                                await navigator.clipboard.writeText(link);
                                toast.success(tr("تم نسخ رابط الدعوة ✅"));
                            } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
                        }} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 font-arabic font-bold text-xs flex items-center gap-1">
                            <Copy className="w-3.5 h-3.5" /> {t("copy_link")}
                        </button>
                    </div>
                    {safeReferral.next_milestone > safeReferral.invited_count && (
                        <div className="mt-3 text-[10px] text-[var(--text-muted)] font-arabic-body">
                            {tr("بقي")} {safeReferral.next_milestone - safeReferral.invited_count} {tr("أصدقاء للوصول للمستوى التالي")}
                        </div>
                    )}
                </div>
            )}

            {safeCoins && (
                <div data-testid="profile-coins-card" className="bg-gradient-to-br from-amber-50 to-yellow-50 dark:from-amber-900/20 dark:to-yellow-900/20 rounded-3xl p-5 border-2 border-amber-300/40 mb-6">
                    <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-2xl bg-amber-400/20 flex items-center justify-center"><Coins className="w-6 h-6 text-amber-600" /></div>
                        <div className="flex-1"><h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("Coins")}</h3><p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("تستخدم Coins لترويج إعلاناتك")}</p></div>
                        <strong className="font-latin text-xl text-amber-700 dark:text-amber-300">{safeCoins.balance.toLocaleString()}</strong>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-arabic-body text-[var(--text-muted)]">
                        <span className="font-bold text-amber-700 dark:text-amber-300">{fill(tr("المستوى {level} من 4"), { level: safeCoins.level })}</span>
                        {safeCoins.pending_coins > 0 && <span>{fill(tr("Coins قيد الانتظار: {n}"), { n: safeCoins.pending_coins.toLocaleString() })}</span>}
                        {safeCoins.expiring_soon_amount > 0 && <span className="text-amber-700 dark:text-amber-300 font-bold">{fill(tr("{amount} Coins تنتهي صلاحيتها قريباً"), { amount: safeCoins.expiring_soon_amount.toLocaleString() })}</span>}
                        <Link to="/wallet" data-testid="profile-wallet-link" className="ms-auto font-arabic font-bold text-[var(--primary)]">{tr("عرض المحفظة وكيف تكسب Coins")}</Link>
                    </div>
                </div>
            )}

            {/* Country switcher — bold card. The ONLY place to change country
                besides initial signup. Per UX spec, removed from topbar + post screen. */}
            <CountryCard />
            <ProfileLocationCard />

            {/* Premium locked notice */}
            <div className="bg-[var(--surface)] rounded-2xl p-3 border border-dashed border-[var(--border)] mb-4 text-center text-xs text-[var(--text-muted)] font-arabic-body">
                {t("premium_locked")}
            </div>

            {/* Quick menu — Settings / About / Terms / Contact / Logout */}
            <div className="bg-[var(--surface)] rounded-3xl border border-[var(--border)] mb-6 overflow-hidden">
                <Link to="/favorites" data-testid="menu-favorites" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Heart className="w-5 h-5 text-red-500" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("المفضلة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/price-alerts" data-testid="menu-price-alerts" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Bell className="w-5 h-5 text-amber-600" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("تنبيهات الأسعار")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/watchlist" data-testid="menu-watchlist" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Bell className="w-5 h-5 text-amber-600" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("قائمة المتابعة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/seller-dashboard" data-testid="menu-seller-dashboard" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><LayoutDashboard className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("لوحة البائع")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/my-reports" data-testid="menu-my-reports" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Flag className="w-5 h-5 text-[var(--warning)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("بلاغاتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/viewings" data-testid="menu-viewings" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><CalendarClock className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مواعيد المعاينة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/adjacent" data-testid="menu-adjacent" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><CalendarClock className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الحزم والحجز والإيجار والمقايضة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/trust" data-testid="menu-trust" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><CalendarClock className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مركز الثقة — التقييم الأعمى والجدية والتوثيق")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/offers" data-testid="menu-offers" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Tag className="w-5 h-5 text-[var(--accent)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("العروض والمفاوضات")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/following" data-testid="menu-following" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Users className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("متابعاتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/saved-searches" data-testid="menu-saved-searches" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Bookmark className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الأبحاث المحفوظة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/hidden-listings" data-testid="menu-hidden-listings" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><EyeOff className="w-5 h-5 text-[var(--text-muted)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الإعلانات المخفية")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/my-cars" data-testid="menu-my-cars" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Car className="w-5 h-5 text-sky-500" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("ملف سيارتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/seller-tools" data-testid="menu-seller-tools" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Settings className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("أدوات البائع والبحث")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/buy-requests" data-testid="menu-buy-requests" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Tag className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("طلبات الشراء")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/my-applications" data-testid="menu-my-applications" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><FileText className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("تقديماتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/guides" data-testid="menu-guides" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Info className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("أدلة الشراء الآمن")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/verify-seller" data-testid="menu-verify-seller" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Shield className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("التحقق من البائع")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/compare" data-testid="menu-compare" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Info className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مقارنة منصات الإعلانات المبوبة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/support" data-testid="menu-support" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Mail className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الدعم والمساعدة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/wallet" data-testid="menu-wallet" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Coins className="w-5 h-5 text-[var(--accent)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("محفظتي")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/notifications" data-testid="menu-notifications" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Bell className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الإشعارات")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/settings" data-testid="menu-settings" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Settings className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الإعدادات")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                {isAdmin && (
                    <Link to="/admin" data-testid="menu-admin-dashboard" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] bg-[var(--accent)]/10 hover:bg-[var(--accent)]/20 transition-colors">
                        <Shield className="w-5 h-5 text-[var(--accent)]" />
                        <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{t("admin_panel")}</span>
                        <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                    </Link>
                )}
                {adminMfaRequired && (
                    <Link to="/settings?security=mfa" data-testid="menu-admin-mfa-required" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] bg-amber-500/10 hover:bg-amber-500/20 transition-colors">
                        <Shield className="w-5 h-5 text-amber-600" />
                        <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("فعّل التحقق بخطوتين للدخول إلى لوحة الإدارة")}</span>
                        <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                    </Link>
                )}
                <Link to="/about" data-testid="menu-about" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Info className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("عن التطبيق")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/safety" data-testid="menu-safety" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Shield className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مركز السلامة")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/terms" data-testid="menu-terms" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <FileText className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الشروط والأحكام")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/privacy" data-testid="menu-privacy" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Shield className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("سياسة الخصوصية")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/contact" data-testid="menu-contact" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Mail className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("تواصل معنا / الإعلان")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <button data-testid="menu-logout" onClick={async () => { if (!claimAction("logout")) return; try { await logout(); nav("/"); } finally { releaseAction("logout"); } }} className="w-full flex items-center gap-3 px-4 py-3.5 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors text-red-600">
                    <LogOut className="w-5 h-5" />
                    <span className="flex-1 font-arabic font-bold text-sm text-start">{tr("تسجيل الخروج")}</span>
                </button>
            </div>

            <ResendVerificationButton />
            <PriceAlertsPanel />
            <ReferralLeaderboard />
            <VoiceCallHistoryPanel />
            <StorefrontSettingsForm />
            <AiAssistantHistoryPanel />

            {/* Download App card — adaptive: highlights the user's platform store */}
            <DownloadAppCard />

            <div className="flex gap-2 mb-4">
                <button data-testid="tab-listings" onClick={() => setTab("listings")} className={`flex-1 sm:flex-none px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center justify-center gap-2 ${safeTab === "listings" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"}`}>
                    <ListIcon className="w-4 h-4" /> {t("my_listings")}
                </button>
                <button data-testid="tab-favorites" onClick={() => setTab("favorites")} className={`flex-1 sm:flex-none px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center justify-center gap-2 ${safeTab === "favorites" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"}`}>
                    <Heart className="w-4 h-4" /> {t("favorites")}
                </button>
                <button data-testid="tab-offers" onClick={() => setTab("offers")} className={`flex-1 sm:flex-none px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center justify-center gap-2 ${safeTab === "offers" ? "bg-[var(--accent)] text-[var(--secondary)]" : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"}`}>
                    <Tag className="w-4 h-4" /> {tr("العروض")}
                </button>
            </div>

            {safeBoostListing && <Suspense fallback={null}><FeatureBoostDialog listingId={safeBoostListing.id} products={safeBoostProducts} onClose={() => setBoostListing(null)} onDone={handleBoostDone} /></Suspense>}
            {safeBoostMessage && <div role="status" className="mb-3 p-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-xs font-arabic-body text-[var(--text-muted)]">{safeBoostMessage}</div>}
            {safeTab === "listings" ? (
                safeMyListings.length === 0 ? (
                    <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)]">
                        <p className="text-[var(--text-muted)] font-arabic-body mb-3">{tr("لم تنشر أي إعلان بعد")}</p>
                        <Link to="/post" data-testid="profile-post-cta" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 rounded-full font-arabic font-bold text-sm">{t("cta_post")}</Link>
                    </div>
                ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        {safeMyListings.map((l) => (
                            <div key={l.id} className="relative group">
                                <ListingCard listing={l} compact />
                                <div className="mt-1 px-1 flex items-center justify-between gap-2 text-[10px] font-arabic-body text-[var(--text-muted)]" data-testid={`my-listing-meta-${l.id}`}>
                                    <span className="truncate">{l.subcategory_label || l.category_label || tr("إعلان")}</span>
                                    <span className={`shrink-0 rounded-full px-1.5 py-0.5 font-bold ${listingStatusTone(l.status) === "positive" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : listingStatusTone(l.status) === "negative" ? "bg-red-500/10 text-red-700 dark:text-red-300" : listingStatusTone(l.status) === "info" ? "bg-sky-500/10 text-sky-700 dark:text-sky-300" : "bg-amber-500/10 text-amber-700 dark:text-amber-300"}`}>{tr(listingStatusLabelAr(l.status, l.status_label))}</span>
                                </div>
                                {(l.status === "active" || l.is_boosted) && <div className="absolute inset-x-2 bottom-6 z-10 flex gap-1.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                                    {l.is_boosted ? <button data-testid={`unboost-listing-${l.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); unboostListing(l); }} className="flex-1 bg-amber-500 text-white px-2 py-1.5 rounded-lg text-[10px] font-arabic font-bold text-center inline-flex items-center justify-center gap-1"><Star className="w-3 h-3 fill-current" />{tr("مُروَّج")} · {tr("إلغاء الترويج")}</button> : <button data-testid={`boost-listing-${l.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setBoostListing(cleanListing(l)); }} className="flex-1 bg-[var(--primary)] text-[var(--primary-fg)] px-2 py-1.5 rounded-lg text-[10px] font-arabic font-bold inline-flex items-center justify-center gap-1"><Sparkles className="w-3 h-3" />{tr("رَوِّج")}</button>}
                                </div>}
                                <button data-testid={`del-listing-${l.id}`} aria-label={tr("حذف الإعلان")} onClick={() => removeListing(l.id)} className="absolute top-2 left-2 z-20 w-8 h-8 bg-red-500 text-white rounded-full flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity">
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        ))}
                    </div>
                )
            ) : safeTab === "favorites" ? (
                safeFavorites.length === 0 ? (
                    <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)]">
                        <p className="text-[var(--text-muted)] font-arabic-body">{tr("لا توجد إعلانات في المفضلة")}</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        {safeFavorites.map((l) => <ListingCard key={l.id} listing={l} compact />)}
                    </div>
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
                            <Link key={offer.id} to={offer.listing_id ? `/listing/${offer.listing_id}` : "/profile"} className="flex items-center gap-3 bg-[var(--surface)] rounded-2xl p-3 border border-[var(--border)] hover:border-[var(--primary)] transition-colors">
                                {offer.listing && offer.listing.images[0] ? <img src={offer.listing.images[0]} alt={offer.listing.title || ""} loading="lazy" decoding="async" width={64} height={64} className="w-16 h-16 rounded-xl object-cover" /> : <div className="w-16 h-16 rounded-xl bg-[var(--surface-elevated)] flex items-center justify-center"><Tag className="w-5 h-5 text-[var(--primary)]" /></div>}
                                <div className="flex-1 min-w-0">
                                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{(offer.listing && offer.listing.title) || tr("إعلان غير متاح")}</div>
                                    <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{offer.is_seller ? tr("عرض وارد") : tr("عرضي")} · {offer.amount.toLocaleString()} {offer.currency || ""}</div>
                                    {offer.expires_at && !["accepted", "rejected", "expired"].includes(offer.status) && <div className="text-[10px] text-amber-600 font-arabic-body">{tr("ينتهي")}: {new Date(offer.expires_at).toLocaleString()}</div>}
                                </div>
                                <div className="flex flex-col items-end gap-1.5">
                                    <span className={`text-[10px] font-arabic font-bold rounded-full px-2 py-1 ${offer.status === "accepted" ? "bg-emerald-100 text-emerald-700" : offer.status === "rejected" || offer.status === "expired" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>{offer.status === "accepted" ? tr("مقبول") : offer.status === "rejected" ? tr("مرفوض") : offer.status === "expired" ? tr("منتهي") : offer.status === "countered" ? tr("عرض مضاد") : tr("قيد المراجعة")}</span>
                                    {offer.is_seller && offer.status === "pending" && (
                                        <div className="flex gap-1">
                                            <button type="button" data-testid={`accept-offer-${offer.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); decideOffer(offer, "accept"); }} disabled={offerBusy === offer.id} className="text-[10px] bg-emerald-600 text-white rounded-lg px-2 py-1 font-arabic font-bold disabled:opacity-50">{tr("قبول")}</button>
                                            <button type="button" data-testid={`counter-offer-${offer.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); decideOffer(offer, "counter"); }} disabled={offerBusy === offer.id} className="text-[10px] bg-amber-100 text-amber-700 rounded-lg px-2 py-1 font-arabic font-bold disabled:opacity-50">{tr("عرض مضاد")}</button>
                                            <button type="button" data-testid={`reject-offer-${offer.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); decideOffer(offer, "reject"); }} disabled={offerBusy === offer.id} className="text-[10px] bg-red-100 text-red-700 rounded-lg px-2 py-1 font-arabic font-bold disabled:opacity-50">{tr("رفض")}</button>
                                        </div>
                                    )}
                                </div>
                            </Link>
                        ))}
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
            <div className="font-latin font-black text-xl text-[var(--primary)]">{value}</div>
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
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const safePhoneValue = safeStr(phone, 20).replace(/[^\d+]/g, "");
    const safeCode = safeStr(code, 10).replace(/\D/g, "");
    const safeStage = stage === "confirm" ? "confirm" : "entry";
    const safeBusy = busy === true;
    const safeError = safeStr(error, 300);
    const display = safePhone(user.phone_full) || safePhone(user.phone);
    const verified = user.phone_verified === true;

    const start = async () => {
        if (safeBusy) return;
        const clean = safePhone(safePhoneValue);
        if (!clean) return setError(tr("أدخل رقم هاتف صالحًا"));
        setBusy(true); setError("");
        try {
            await api.post("/auth/phone-verification/start", { phone: clean, country_code: safeCountry(user.country_code) || undefined });
            setStage("confirm");
        } catch (e) { setError(errorDetail(e, tr("تعذر إرسال رمز التحقق"))); }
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
        } catch (e) { setError(errorDetail(e, tr("تعذر تأكيد رمز التحقق"))); }
        finally { setBusy(false); }
    };

    if (editing === true) return (
        <div className="mt-2 max-w-sm space-y-2">
            <div className="flex items-center gap-2">
                <span className="text-sm font-bold font-latin shrink-0 text-[var(--text-muted)]">{user.country_code === "EG" ? "+20" : user.country_code === "AE" ? "+971" : user.country_code === "KW" ? "+965" : user.country_code === "QA" ? "+974" : user.country_code === "BH" ? "+973" : user.country_code === "OM" ? "+968" : user.country_code === "SA" ? "+966" : ""}</span>
                <input aria-label={tr("رقم الجوال")} data-testid="profile-phone-input" type="tel" inputMode="numeric" value={safePhoneValue} onChange={(e) => setPhone(safeStr(e.target.value, 20).replace(/[^\d+]/g, ""))} placeholder="5xxxxxxxx" disabled={safeStage === "confirm" || safeBusy} className="flex-1 bg-[var(--surface-elevated)] rounded-lg px-3 py-1.5 text-sm border border-[var(--primary)] outline-none font-latin tracking-wider disabled:opacity-60" autoFocus />
                {safeStage === "entry" && <button data-testid="profile-phone-start" onClick={start} disabled={safeBusy} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 rounded-lg text-xs font-arabic font-bold disabled:opacity-50">{safeBusy ? "..." : tr("إرسال الرمز")}</button>}
            </div>
            {safeStage === "confirm" && <div className="flex items-center gap-2"><input aria-label={tr("رمز التحقق")} data-testid="profile-phone-code" type="text" inputMode="numeric" value={safeCode} onChange={(e) => setCode(safeStr(e.target.value, 10).replace(/\D/g, ""))} placeholder={tr("رمز التحقق")} className="flex-1 bg-[var(--surface-elevated)] rounded-lg px-3 py-1.5 text-sm border border-[var(--primary)] outline-none font-latin tracking-wider" /><button data-testid="profile-phone-confirm" onClick={confirm} disabled={safeBusy} className="bg-emerald-600 text-white px-3 py-1.5 rounded-lg text-xs font-arabic font-bold disabled:opacity-50">{safeBusy ? "..." : tr("تأكيد")}</button></div>}
            {safeError && <p className="text-[11px] font-arabic-body text-red-600">{safeError}</p>}
            <button onClick={() => { setEditing(false); setPhone(user.phone || ""); setStage("entry"); setCode(""); setError(""); }} className="text-[var(--text-muted)] text-xs font-arabic">{tr("إلغاء")}</button>
        </div>
    );
    return <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1 flex items-center gap-2 flex-wrap">
        {display ? <><span className="font-latin tracking-wider">{display}</span><span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${verified ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>{verified ? tr("موثّق") : tr("غير موثّق")}</span>{user.city && <span> • {safeStr(user.city, 100)}</span>}</> : <span className="text-amber-700 dark:text-amber-400">{tr("لم يتم إضافة رقم جوال")}</span>}
        <button data-testid="profile-phone-edit" onClick={() => setEditing(true)} className="inline-flex items-center gap-1 text-[var(--primary)] hover:underline text-[10px] font-arabic font-bold"><Edit3 className="w-3 h-3" /> {verified ? tr("تعديل الرقم") : tr("إضافة وتوثيق الجوال")}</button>
    </p>;
}

function PwaInstallButton() {
    const pwaInstallEnabled = useFeatureFlag("pwa_install");
    const validPrompt = (v) => { try { return isObj(v) && typeof v.prompt === "function" ? v : null; } catch (_) { return null; } };
    const [installPrompt, setInstallPrompt] = useState(() => { try { return typeof window === "undefined" ? null : validPrompt(window.__harajPwaInstallPrompt); } catch (_) { return null; } });
    const [standalone, setStandalone] = useState(() => { try { return typeof window !== "undefined" && ((typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches === true) || (window.navigator && window.navigator.standalone === true)); } catch (_) { return false; } });

    useEffect(() => {
        const syncInstallability = () => { try { setInstallPrompt(validPrompt(window.__harajPwaInstallPrompt)); } catch (_) { setInstallPrompt(null); } };
        const installed = () => { setInstallPrompt(null); setStandalone(true); };
        window.addEventListener("harajpwa:installable", syncInstallability);
        window.addEventListener("harajpwa:installed", installed);
        return () => {
            window.removeEventListener("harajpwa:installable", syncInstallability);
            window.removeEventListener("harajpwa:installed", installed);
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
    if (validPrompt(installPrompt)) return <button type="button" data-testid="pwa-install-button" onClick={install} className="w-full flex items-center justify-center gap-2 py-3 rounded-2xl border border-[var(--primary)] text-[var(--primary)] bg-[var(--primary)]/5 font-arabic font-bold text-sm mb-3 hover:bg-[var(--primary)]/10"><DownloadIcon className="w-4 h-4" />{tr("تثبيت نسخة الويب على جهازك")}</button>;
    const isIOS = typeof navigator !== "undefined" && /iPad|iPhone|iPod/.test(safeStr(navigator.userAgent, 500));
    return isIOS ? <p className="mb-3 text-[11px] text-[var(--text-muted)] font-arabic-body">{tr("للتثبيت على iPhone أو iPad، افتح زر المشاركة في Safari ثم اختر «إضافة إلى الشاشة الرئيسية». ")}</p> : null;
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
        <div data-testid="profile-download-card" className="bg-gradient-to-br from-[var(--primary)]/10 via-[var(--surface)] to-[var(--accent)]/10 rounded-3xl border border-[var(--primary)]/30 p-5 mb-6">
            <div className="flex items-center gap-2 mb-3">
                <DownloadIcon className="w-5 h-5 text-[var(--primary)]" />
                <h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("حمّل التطبيق")}</h3>
            </div>
            <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-4">{tr("تجربة أسرع، إشعارات فورية، ومميزات حصرية على الجوال.")}</p>
            <PwaInstallButton />

            {primary && (
                <button
                    data-testid={`download-primary-${primary.key}`}
                    onClick={() => open(primary)}
                    disabled={!primary.url}
                    className={`w-full flex items-center justify-center gap-3 py-3.5 rounded-2xl font-arabic font-black text-sm mb-3 transition-all ${primary.url ? "bg-[var(--primary)] text-[var(--primary-fg)] hover:scale-[1.02] active:scale-95 shadow-lg shadow-[var(--primary)]/30" : "bg-[var(--surface-elevated)] text-[var(--text-muted)] cursor-not-allowed"}`}
                >
                    <primary.Icon className="w-5 h-5" />
                    {primary.url ? `${tr("نزّل من")} ${primary.label}` : `${primary.label} — ${tr("قريباً")}`}
                </button>
            )}

            <div className={`grid ${primary ? "grid-cols-2" : "grid-cols-3"} gap-2`}>
                {others.map(s => (
                    <button
                        key={s.key}
                        data-testid={`download-store-${s.key}`}
                        onClick={() => open(s)}
                        disabled={!s.url}
                        className={`flex flex-col items-center gap-1 px-3 py-3 rounded-2xl border transition-all ${s.url ? "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--primary)] hover:bg-[var(--primary)]/5" : "border-[var(--border)] bg-[var(--surface-elevated)] opacity-60 cursor-not-allowed"}`}
                    >
                        <s.Icon className="w-5 h-5 text-[var(--text)]" />
                        <span className="text-[11px] font-arabic font-bold text-[var(--text)]">{s.label}</span>
                        <span className="text-[10px] text-[var(--text-muted)]">{s.url ? s.sub : tr("قريباً")}</span>
                    </button>
                ))}
            </div>
        </div>
    );
}

