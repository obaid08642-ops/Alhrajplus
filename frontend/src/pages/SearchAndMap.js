import { currencyLabelFor as rawCurrencyLabelFor } from "../lib/currency";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams as rawUseSearchParams } from "react-router-dom";
import { MapContainer, TileLayer, Marker, Popup, useMap, useMapEvents } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import L from "@/lib/leafletIcons";
import api from "@/lib/api";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { useFeatureFlag as rawUseFeatureFlag } from "@/contexts/FeatureFlagsContext";
import ListingCard from "@/components/listings/ListingCard";
import TrustBadge from "@/components/listings/TrustBadge";
import LocationPicker from "@/components/LocationPicker";
import {
    selectionLeaf as rawSelectionLeaf, selectionPathLabel as rawSelectionPathLabel, selectionNames as rawSelectionNames,
    fetchSelectionById as rawFetchSelectionById, resolveLegacySelection as rawResolveLegacySelection,
} from "@/lib/locationSelection";
import TaxonomyFilters, { cfParams as rawCfParams, cfFromSearchParams as rawCfFromSearchParams } from "@/components/TaxonomyFilters";
import { LISTINGS_PAGE_LIMIT, listingPageState as rawListingPageState, nextListingPageParams as rawNextListingPageParams, appendUniqueById as rawAppendUniqueById } from "@/lib/cursorPaging";
import { zeroResultRecovery as rawZeroResultRecovery, normalizeRecentSearches as rawNormalizeRecentSearches, pushRecentSearch as rawPushRecentSearch } from "@/lib/searchRecovery";
import { Search as SearchIcon, Mic, Image as ImageIcon, Loader2 } from "lucide-react";
import { toast } from "sonner";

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
function useSearchParams() { let pair = null; try { pair = rawUseSearchParams(); } catch (_) {} const rawParams = Array.isArray(pair) ? pair[0] : null; const rawSetter = Array.isArray(pair) ? pair[1] : null;
  const params = { get: (k) => { try { const v = rawParams && typeof rawParams.get === "function" ? rawParams.get(k) : null; return typeof v === "string" ? safeStr(v, 500) : null; } catch (_) { return null; } },
    entries: function* () { try { if (rawParams && typeof rawParams.entries === "function") { for (const [k, v] of rawParams.entries()) yield [safeKey(k), safeStr(v, 500)]; } } catch (_) {} } };
  const setter = (next) => { try { if (typeof rawSetter !== "function") return; if (isObj(next)) { const out = {}; for (const k of Object.keys(next).slice(0, 20)) { const key = safeKey(k); if (key) out[key] = safeStr(next[k], 500); } rawSetter(out); } else if (typeof next === "function") rawSetter((prev) => { const v = next(prev); return isObj(v) ? safeCfObject(v) : {}; }); } catch (_) {} };
  return [params, setter]; }
function currencyLabelFor(it) { try { return safeCurrency(rawCurrencyLabelFor(cleanListing(it) || {})) || safeCurrency(it && (it.currency_code || it.currency)); } catch (_) { return ""; } }
function selectionLeaf(sel) { try { const r = rawSelectionLeaf(cleanSelection(sel)); if (!isObj(r)) return null; const id = safeId(r.id); return id ? { ...safeDeep(r), id, name: safeStr(r.name, 200) } : null; } catch (_) { return null; } }
function selectionNames(sel) { try { const r = rawSelectionNames(cleanSelection(sel)); return { city: safeStr(r && r.city, 100), district: safeStr(r && r.district, 100) }; } catch (_) { return { city: "", district: "" }; } }
function selectionPathLabel(sel, lang) { try { return safeStr(rawSelectionPathLabel(cleanSelection(sel), safeLang(lang)), 300); } catch (_) { return ""; } }
async function fetchSelectionById(id, country, lang) { const sid = safeId(id), cc = safeCountry(country); if (!sid || !cc) return {}; try { return cleanSelection(await rawFetchSelectionById(sid, cc, safeLang(lang))); } catch (_) { return {}; } }
async function resolveLegacySelection(country, city, district, lang) { const cc = safeCountry(country); if (!cc) return {}; try { return cleanSelection(await rawResolveLegacySelection(cc, safeStr(city, 100), safeStr(district, 100), safeLang(lang))); } catch (_) { return {}; } }
function cfParams(cf) { try { const r = rawCfParams(safeCfObject(cf)); const out = {}; if (isObj(r)) for (const k of Object.keys(r).slice(0, 50)) { const key = safeKey(k); if (!key) continue; const v = r[k]; if (typeof v === "string") { const x = safeStr(v, 200); if (x) out[key] = x; } else if (typeof v === "number" && Number.isFinite(v)) out[key] = v; else if (typeof v === "boolean") out[key] = v; } return out; } catch (_) { return {}; } }
function cfFromSearchParams(sp) { try { return safeCfObject(rawCfFromSearchParams(sp)); } catch (_) { return {}; } }
function cleanRecent(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) {} for (const it of arr.slice(0, 20)) { const x = safeStr(it, 200).trim(); if (x && !seen.has(x)) { seen.add(x); out.push(x); if (out.length >= 10) break; } } return out; }
function normalizeRecentSearches(raw) { try { return cleanRecent(rawNormalizeRecentSearches(typeof raw === "string" ? raw.slice(0, 10000) : raw)); } catch (_) { return []; } }
function pushRecentSearch(prev, value) { const v = safeStr(value, 200).trim(); if (!v) return cleanRecent(prev); try { return cleanRecent(rawPushRecentSearch(cleanRecent(prev), v)); } catch (_) { return cleanRecent([v, ...cleanRecent(prev)]); } }
function zeroResultRecovery(arg) { let raw = []; try { raw = rawZeroResultRecovery(isObj(arg) ? { query: safeStr(arg.query, 200), filters: safeDeep(arg.filters) || {} } : {}); } catch (_) { raw = []; }
  const out = [], seen = new Set(); const ids = ["clear_filters","broaden","save_alert","buy_request","browse_all"];
  for (const a of (Array.isArray(raw) ? raw : []).slice(0, 10)) { try { if (!isObj(a) || !ids.includes(a.id) || seen.has(a.id)) continue; const href = safeInternalPath(a.href); if ((a.id === "save_alert" || a.id === "buy_request" || a.id === "browse_all") && !href) continue; seen.add(a.id); out.push({ id: a.id, href: href || "/", query: safeStr(a.query, 200) }); } catch (_) {} } return out; }
function safeListingPage(data, opts) { let raw = null; try { raw = rawListingPageState(data, opts); } catch (_) {} if (!isObj(raw)) return { items: cleanListings(itemsOf(data)), nextCursor: null, hasMore: false }; return { items: cleanListings(raw.items), nextCursor: safeCursor(raw.nextCursor), hasMore: raw.hasMore === true }; }
function listingPageState(data, opts) { return safeListingPage(data, opts); }
function nextListingPageParams(opts) { let raw = {}; try { raw = rawNextListingPageParams({ cursor: safeCursor(opts && opts.cursor), page: safeInt(opts && opts.page, 10000) || 1, sort: safeSort(opts && opts.sort) }); } catch (_) {} const out = {}; try { if (isObj(raw)) { const c = safeCursor(raw.cursor); if (c) out.cursor = c; const pg = safeInt(raw.page, 10000); if (pg > 0) out.page = pg; } } catch (_) {} return out; }
function appendUniqueById(prev, next) { const base = cleanListings(prev), incoming = cleanListings(next); let merged = null; try { merged = rawAppendUniqueById(base, incoming); } catch (_) {} const cleaned = cleanListings(merged); if (cleaned.length) return cleaned.slice(0, 500); const seen = new Set(base.map((x) => x.id)); return [...base, ...incoming.filter((x) => !seen.has(x.id))].slice(0, 500); }
function cleanMapItems(raw) { return cleanListings(raw).filter((it) => it.lat != null && it.lng != null).slice(0, 500); }
function escapeHtml(v) { return safeStr(v, 100).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }

// Category emoji map (mirrors web categories)
// ============================================================
// Category-specific SVG icons for map pins. Lucide-equivalent paths, inlined
// as 14px white glyphs so they render crisp at any DPR. Replaces flat emoji
// (emoji don't always render in Leaflet divIcon on Safari + old Android Chrome).
// Stroke=2 with linejoin=round matches the lucide-react aesthetic the rest
// of the app uses.
// ============================================================
const SVG_BASE = "stroke=\"white\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" fill=\"none\"";
const CATEGORY_SVG = {
    cars: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M19 17h2v-3.28a1.81 1.81 0 0 0-1.06-1.66l-1.66-.76l-1.21-1.95A1.94 1.94 0 0 0 15.39 8H8.61a2 2 0 0 0-1.7.95L5.71 11l-1.66.74A1.85 1.85 0 0 0 3 13.5V17h2"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/></svg>`,
    motors: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M15 17.5h-5L8 11l4-3 4 6"/></svg>`,
    real_estate: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`,
    apartments: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><rect width="16" height="20" x="4" y="2" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/></svg>`,
    electronics: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><rect width="14" height="20" x="5" y="2" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
    mobiles: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><rect width="14" height="20" x="5" y="2" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
    computers: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
    furniture: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M3 18v-6a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v6"/><path d="M2 21v-3a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v3"/><path d="M4 18h16"/></svg>`,
    fashion: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z"/></svg>`,
    jewelry: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><polygon points="6 3 18 3 22 9 12 22 2 9"/><line x1="11" y1="3" x2="8" y2="9"/><line x1="13" y1="3" x2="16" y2="9"/><line x1="2" y1="9" x2="22" y2="9"/></svg>`,
    jobs: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><rect width="20" height="14" x="2" y="7" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>`,
    services: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`,
    sports: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><circle cx="12" cy="12" r="10"/><path d="m4.93 4.93 4.24 4.24M14.83 9.17l4.24-4.24M14.83 14.83l4.24 4.24M9.17 14.83l-4.24 4.24"/></svg>`,
    games: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><line x1="6" y1="11" x2="10" y2="11"/><line x1="8" y1="9" x2="8" y2="13"/><line x1="15" y1="12" x2="15.01" y2="12"/><line x1="18" y1="10" x2="18.01" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258A4 4 0 0 0 17.32 5z"/></svg>`,
    books: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`,
    food: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M3 11h18M3 11l1 7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2l1-7"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    pets: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="20" cy="16" r="2"/><path d="M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10z"/></svg>`,
    baby: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><circle cx="12" cy="12" r="10"/><path d="M9 12h.01M15 12h.01M9.5 16a3.5 3.5 0 0 0 5 0"/></svg>`,
    beauty: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/></svg>`,
    industrial: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2z"/></svg>`,
    agricultural: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M2 22c1.25-.987 2.27-1.975 3.9-2.2a5.56 5.56 0 0 1 3.8 1.5a4 4 0 0 0 6 0a5.5 5.5 0 0 1 3.3-1.5c1.71.06 3.13.74 4 2.2"/><path d="M2 16c1.25-.987 2.27-1.975 3.9-2.2a5.56 5.56 0 0 1 3.8 1.5a4 4 0 0 0 6 0a5.5 5.5 0 0 1 3.3-1.5c1.71.06 3.13.74 4 2.2"/><path d="M12 2v6M9 5l3 3 3-3"/></svg>`,
    art: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><circle cx="13.5" cy="6.5" r=".5" fill="white"/><circle cx="17.5" cy="10.5" r=".5" fill="white"/><circle cx="8.5" cy="7.5" r=".5" fill="white"/><circle cx="6.5" cy="12.5" r=".5" fill="white"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>`,
    auction: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="m14 13-7.5 7.5c-.83.83-2.17.83-3 0 0 0 0 0 0 0a2.12 2.12 0 0 1 0-3L11 10"/><path d="m16 16 6-6"/><path d="m8 8 6-6"/><path d="m9 7 8 8"/><path d="m21 11-8-8"/></svg>`,
    general: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`,
};

function svgForCategory(category) {
    const key = safeKey(category);
    return (key && Object.prototype.hasOwnProperty.call(CATEGORY_SVG, key) ? CATEGORY_SVG[key] : CATEGORY_SVG.general);
}

// Hologram pin: floating, glowing price chip + category SVG icon
function buildHologramIcon(arg) {
    const { price, currency, category } = isObj(arg) ? arg : {};
    const amount = safeNum(price);
    const hasPrice = amount > 0;
    const display = hasPrice ? escapeHtml(amount.toLocaleString()) : "★";
    const sub = escapeHtml(hasPrice ? (safeCurrency(currency) || "") : (safeKey(category) || "—"));
    const svg = svgForCategory(category);
    return L.divIcon({
        className: "hologram-pin-wrap",
        iconSize: [78, 78],
        iconAnchor: [39, 70],
        popupAnchor: [0, -64],
        html: `
          <div class="hologram-pin">
            <div class="hp-ring hp-ring-1"></div>
            <div class="hp-ring hp-ring-2"></div>
            <div class="hp-chip">
              <div class="hp-emoji" style="display:flex;align-items:center;justify-content:center;margin-bottom:2px">${svg}</div>
              <div class="hp-price">${display}</div>
              <div class="hp-curr">${sub}</div>
            </div>
            <div class="hp-stem"></div>
            <div class="hp-base"></div>
          </div>
        `,
    });
}

function buildMyLocationIcon() {
    return L.divIcon({
        className: "hologram-pin-wrap",
        iconSize: [40, 40],
        iconAnchor: [20, 20],
        html: `<div class="me-pin"><div class="me-core"></div><div class="me-pulse"></div></div>`,
    });
}

export function SearchPage() {
    const [searchParams, setSearchParams] = useSearchParams();
    const { user } = useAuth();
    const { country } = useCountry();
    const { t, tr, lang } = useI18n();
    const imageSearchEnabled = useFeatureFlag("image_search");
    const voiceSearchEnabled = useFeatureFlag("voice_search");
    const [q, setQ] = useState(safeStr(searchParams.get("q"), 200));
    const [results, setResults] = useState([]);
    const [fuzzy, setFuzzy] = useState(false);
    const [loading, setLoading] = useState(false);
    // Load-more paging: keyset next_cursor for newest/oldest, offset
    // ?page= fallback for other sorts / older backends (cursorPaging).
    const [page, setPage] = useState(1);
    const [nextCursor, setNextCursor] = useState(null);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const loadMoreInflightRef = useRef(false);
    // Params of the search currently on screen; load-more must page
    // that exact query, not half-typed filter state.
    const lastSearchParamsRef = useRef(null);
    const searchSeqRef = useRef(0);
    const [voiceActive, setVoiceActive] = useState(false);
    const [voiceMessage, setVoiceMessage] = useState("");
    const [imageBusy, setImageBusy] = useState(false);
    const imageInputRef = useRef(null);
    const voiceRecorderRef = useRef(null);
    const [showFilters, setShowFilters] = useState(false);
    const [sortBy, setSortBy] = useState(safeSort(searchParams.get("sort")));
    const [days, setDays] = useState(safeDays(searchParams.get("days")));
    const [minPrice, setMinPrice] = useState(strictPrice(searchParams.get("min")));
    const [maxPrice, setMaxPrice] = useState(strictPrice(searchParams.get("max")));
    const [locationFilter, setLocationFilter] = useState({});
    const initialLocationId = safeId(searchParams.get("location_id")) || "";
    const initialCityName = safeStr(searchParams.get("city"), 100);
    const [categories, setCategories] = useState([]);
    const [categoryKey, setCategoryKey] = useState(safeKey(searchParams.get("category")));
    const [subcategoryKey, setSubcategoryKey] = useState(safeKey(searchParams.get("sub")));
    const [cfFilters, setCfFilters] = useState(() => cfFromSearchParams(searchParams));
    // Slice C trust filters (seller_type / verified_only / min_trust /
    // has_real_price / photo_only), deep-linkable like the rest.
    const [sellerType, setSellerType] = useState(["individual","trader"].includes(searchParams.get("seller_type")) ? searchParams.get("seller_type") : "");
    const [verifiedOnly, setVerifiedOnly] = useState(searchParams.get("verified_only") === "true");
    const [minTrust, setMinTrust] = useState(["contact_verified","established","trusted"].includes(searchParams.get("min_trust")) ? searchParams.get("min_trust") : "");
    const [hasRealPrice, setHasRealPrice] = useState(searchParams.get("has_real_price") === "true");
    const [photoOnly, setPhotoOnly] = useState(searchParams.get("photo_only") === "true");
    const [userLoc, setUserLoc] = useState(null);
    const [recentSearches, setRecentSearches] = useState([]);
    const recentKey = `hp_recent_searches_${safeCountry(country) || "XX"}`;
    const safeQ = safeStr(q, 200);
    const safeResults = cleanListings(results);
    const safeCategories = cleanCategories(categories);
    const safeSortBy = safeSort(sortBy);
    const safeDaysValue = safeDays(days);
    const safeMinPrice = strictPrice(minPrice);
    const safeMaxPrice = strictPrice(maxPrice);
    const safeCategoryKey = safeKey(categoryKey);
    const safeSubcategoryKey = safeKey(subcategoryKey);
    const safeSellerType = ["individual","trader"].includes(sellerType) ? sellerType : "";
    const safeMinTrust = ["contact_verified","established","trusted"].includes(minTrust) ? minTrust : "";
    const safeCfFilters = safeCfObject(cfFilters);
    const safeLocationFilter = cleanSelection(locationFilter);
    const safeRecentSearches = cleanRecent(recentSearches);
    const safeUserLoc = isObj(userLoc) && safeLat(userLoc.lat) != null && safeLng(userLoc.lng) != null ? { lat: safeLat(userLoc.lat), lng: safeLng(userLoc.lng) } : null;
    const safePage = Math.min(safeInt(page, 10000) || 1, 10000);
    const safeNextCursor = safeCursor(nextCursor);
    const safeHasMore = hasMore === true;
    const safeLoading = loading === true;
    const safeLoadingMore = loadingMore === true;
    const safeFuzzy = fuzzy === true;
    const safeVoiceMessage = safeStr(voiceMessage, 300);
    useEffect(() => {
        try { setRecentSearches(normalizeRecentSearches(window.localStorage.getItem(recentKey))); }
        catch (_) { setRecentSearches([]); }
    }, [recentKey]);
    const rememberSearch = (value) => {
        if (!safeStr(value, 200).trim()) return;
        setRecentSearches((prev) => {
            const next = pushRecentSearch(prev, value);
            try { window.localStorage.setItem(recentKey, JSON.stringify(next)); } catch (_) { /* private mode */ }
            return next;
        });
    };
    const clearAllFilters = () => {
        setDays(""); setMinPrice(""); setMaxPrice(""); setCategoryKey("");
        setSubcategoryKey(""); setCfFilters({}); setSellerType("");
        setVerifiedOnly(false); setMinTrust(""); setHasRealPrice(false);
        setPhotoOnly(false); setLocationFilter({});
    };

    // Preselect from ?location_id= (canonical) or legacy ?city= name.
    const preselectedRef = useRef(false);
    useEffect(() => {
        if (!country || preselectedRef.current) return;
        preselectedRef.current = true;
        const preselect = initialLocationId
            ? fetchSelectionById(initialLocationId, country, lang)
            : initialCityName
                ? resolveLegacySelection(country, initialCityName, "", lang)
                : Promise.resolve({});
        preselect.then((selection) => {
            if (selection && Object.keys(cleanSelection(selection)).length) setLocationFilter(cleanSelection(selection));
        }).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [country]);

    // Country switch resets the location filter (isolation).
    const prevSearchCountryRef = useRef("");
    useEffect(() => {
        if (!country) return;
        const prev = prevSearchCountryRef.current;
        prevSearchCountryRef.current = country;
        if (prev && prev !== country) setLocationFilter({});
    }, [country]);

    useEffect(() => {
        api.get("/meta/categories", { params: { lang } })
            .then(({ data }) => setCategories(cleanCategories(itemsOf(data))))
            .catch(() => setCategories([]));
    }, [lang, country]);

    useEffect(() => {
        if ((safeSortBy === "nearest" || safeSortBy === "farthest") && typeof navigator !== "undefined" && navigator.geolocation) {
            navigator.geolocation.getCurrentPosition(
                (pos) => { const lat = safeLat(pos && pos.coords && pos.coords.latitude), lng = safeLng(pos && pos.coords && pos.coords.longitude); setUserLoc(lat != null && lng != null ? { lat, lng } : null); },
                () => setUserLoc(null),
                { timeout: 4000 }
            );
        }
    }, [sortBy]);

    useEffect(() => {
        // Debounce search input by 300ms and cancel any previous in-flight request.
        const ctrl = new AbortController();
        const timer = setTimeout(async () => {
            setLoading(true);
            const seq = ++searchSeqRef.current;
            try {
                // Backend caps /listings at 20/page; asking for the cap
                // makes a full page recognisable for load-more.
                const params = { q: safeQ.trim() || undefined, country_code: safeCountry(country) || undefined, limit: LISTINGS_PAGE_LIMIT, sort: safeSortBy };
                if (safeDaysValue) params.days = safeDaysValue;
                if (safeCategoryKey) params.category = safeCategoryKey;
                if (safeCategoryKey && safeSubcategoryKey) params.subcategory = safeSubcategoryKey;
                if (safeCategoryKey) Object.assign(params, cfParams(safeCfFilters));
                if (safeMinPrice) params.min_price = safeMinPrice;
                if (safeMaxPrice) params.max_price = safeMaxPrice;
                if (safeSellerType) params.seller_type = safeSellerType;
                if (verifiedOnly === true) params.verified_only = true;
                if (safeMinTrust) params.min_trust = safeMinTrust;
                if (hasRealPrice === true) params.has_real_price = true;
                if (photoOnly === true) params.photo_only = true;
                // Canonical location filter by ID; the server expands to
                // descendants and dual-reads legacy name-only listings.
                const leaf = selectionLeaf(safeLocationFilter);
                if (leaf?.id) params.location_id = leaf.id;
                if ((safeSortBy === "nearest" || safeSortBy === "farthest") && safeUserLoc) {
                    params.lat = safeUserLoc.lat;
                    params.lng = safeUserLoc.lng;
                }
                const { data } = await api.get("/listings", { params, signal: ctrl.signal });
                if (seq !== searchSeqRef.current) return;
                const first = listingPageState(data);
                const nextItems = first.items;
                lastSearchParamsRef.current = params;
                setResults(nextItems);
                setPage(1);
                setNextCursor(first.nextCursor);
                setHasMore(first.hasMore);
                setFuzzy(isObj(data) && data.fuzzy === true);
                // Log a search event so the smart-notif worker can re-engage the user
                // if they bounce. Fire-and-forget; ignore errors for guests / aborts.
                if (safeQ.trim().length >= 2) {
                    rememberSearch(safeQ);
                    api.post("/search/log", { query: safeQ.trim(), country_code: safeCountry(country) || undefined, results: nextItems.length }).catch(() => {});
                    if (nextItems.length === 0) {
                        // Dialect dictionary learning from empty search.
                        api.post("/search/empty", { term: safeQ.trim(), result_count: 0 }).catch(() => {});
                    }
                    api.post("/users/me/search-event", {
                        query: safeQ.trim(),
                        city: selectionNames(safeLocationFilter).city || safeStr(user && user.city, 100) || "",
                        results_count: nextItems.length,
                    }).catch(() => {});
                }
            } catch (_) { /* ignore — search aborted or transient network */ } finally { setLoading(false); }
        }, 300);
        return () => { clearTimeout(timer); ctrl.abort(); };
    }, [q, user, sortBy, days, minPrice, maxPrice, userLoc, country, locationFilter, categoryKey, subcategoryKey, cfFilters, sellerType, verifiedOnly, minTrust, hasRealPrice, photoOnly]);

    const loadMoreResults = async () => {
        if (safeLoading || safeLoadingMore || !safeHasMore || loadMoreInflightRef.current) return;
        const rawBase = lastSearchParamsRef.current;
        if (!isObj(rawBase)) return;
        const base = { q: safeStr(rawBase.q, 200).trim() || undefined, country_code: safeCountry(rawBase.country_code) || undefined, limit: LISTINGS_PAGE_LIMIT, sort: safeSort(rawBase.sort) };
        if (safeDays(rawBase.days)) base.days = safeDays(rawBase.days);
        if (safeKey(rawBase.category)) base.category = safeKey(rawBase.category);
        if (base.category && safeKey(rawBase.subcategory)) base.subcategory = safeKey(rawBase.subcategory);
        if (strictPrice(rawBase.min_price)) base.min_price = strictPrice(rawBase.min_price);
        if (strictPrice(rawBase.max_price)) base.max_price = strictPrice(rawBase.max_price);
        if (["individual","trader"].includes(rawBase.seller_type)) base.seller_type = rawBase.seller_type;
        if (rawBase.verified_only === true) base.verified_only = true;
        if (["contact_verified","established","trusted"].includes(rawBase.min_trust)) base.min_trust = rawBase.min_trust;
        if (rawBase.has_real_price === true) base.has_real_price = true;
        if (rawBase.photo_only === true) base.photo_only = true;
        if (safeId(rawBase.location_id)) base.location_id = safeId(rawBase.location_id);
        if (safeLat(rawBase.lat) != null && safeLng(rawBase.lng) != null) { base.lat = safeLat(rawBase.lat); base.lng = safeLng(rawBase.lng); }
        for (const k of Object.keys(rawBase)) { if (k.startsWith("cf_") && safeKey(k)) { const v = rawBase[k]; if (typeof v === "string" && safeStr(v, 200)) base[k] = safeStr(v, 200); else if (typeof v === "number" && Number.isFinite(v)) base[k] = v; else if (typeof v === "boolean") base[k] = v; } }
        loadMoreInflightRef.current = true;
        setLoadingMore(true);
        const seq = searchSeqRef.current;
        const usedCursor = safeNextCursor;
        try {
            const params = {
                ...base,
                ...nextListingPageParams({ cursor: usedCursor, page: safePage, sort: base.sort }),
            };
            const { data } = await api.get("/listings", { params });
            // A newer search replaced the results mid-flight: drop this page.
            if (seq !== searchSeqRef.current) return;
            const next = listingPageState(data, { loaded: safeResults.length });
            setResults((prev) => appendUniqueById(prev, next.items));
            setPage(safePage + 1);
            setNextCursor(next.nextCursor);
            setHasMore(next.hasMore);
        } catch (_) {
            // Keep hasMore so the button retries; a rejected cursor
            // (422) falls back to offset paging on the next attempt.
            if (usedCursor && seq === searchSeqRef.current) setNextCursor(null);
        } finally {
            setLoadingMore(false);
            loadMoreInflightRef.current = false;
        }
    };

    const updateQueryFromAssist = (text) => {
        const query = safeStr(text, 200).trim();
        if (!query) return;
        setQ(query);
        setSearchParams({ q: query });
    };

    const transcribeBrowserRecording = async (blob) => {
        const form = new FormData();
        form.append("audio", blob, `web-search-${Date.now()}.webm`);
        const { data } = await api.post("/ai/transcribe", form);
        if (!isObj(data) || !safeStr(data.text, 200).trim()) throw new Error("empty transcription");
        updateQueryFromAssist(data.text);
    };

    const toggleRecordedVoiceFallback = async () => {
        if (voiceRecorderRef.current) {
            voiceRecorderRef.current.stop();
            return;
        }
        if (typeof navigator === "undefined" || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") {
            setVoiceMessage(tr("المتصفح لا يدعم البحث الصوتي"));
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const chunks = [];
            const recorder = new MediaRecorder(stream);
            recorder.ondataavailable = (event) => { try { if (event && event.data && event.data.size) chunks.push(event.data); } catch (_) {} };
            recorder.onstop = async () => {
                voiceRecorderRef.current = null;
                setVoiceMessage(tr("جارٍ تحويل الصوت إلى نص..."));
                try {
                    await transcribeBrowserRecording(new Blob(chunks, { type: recorder.mimeType || "audio/webm" }));
                    setVoiceMessage("");
                } catch (_) {
                    setVoiceMessage(tr("تعذر تحويل التسجيل إلى نص. حاول مرة أخرى."));
                } finally {
                    try { stream.getTracks().forEach((track) => { try { track.stop(); } catch (_) {} }); } catch (_) {}
                    setVoiceActive(false);
                }
            };
            voiceRecorderRef.current = recorder;
            setVoiceMessage(tr("جارٍ التسجيل... اضغط لإيقافه."));
            setVoiceActive(true);
            recorder.start();
        } catch (_) {
            setVoiceActive(false);
            setVoiceMessage(tr("تعذر الوصول إلى الميكروفون. تحقق من إذن المتصفح."));
        }
    };

    const startVoice = () => {
        if (!voiceSearchEnabled) return;
        const SR = typeof window !== "undefined" ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
        if (!SR) return toggleRecordedVoiceFallback();
        const locale = { ar: "ar-SA", en: "en-US", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD", fr: "fr-FR" }[safeLang(lang)] || "ar-SA";
        const r = new SR();
        r.lang = locale;
        r.continuous = false;
        r.interimResults = false;
        setVoiceMessage(tr("جارٍ الاستماع..."));
        setVoiceActive(true);
        r.onresult = (e) => { try { updateQueryFromAssist(e && e.results && e.results[0] && e.results[0][0] && e.results[0][0].transcript); } catch (_) {} };
        r.onerror = () => setVoiceMessage(tr("تعذر التعرف على الصوت. حاول مرة أخرى."));
        r.onend = () => setVoiceActive(false);
        r.start();
    };

    const searchByImage = async (file) => {
        if (!file || imageBusy === true) return;
        if (typeof file.type !== "string" || !file.type.startsWith("image/")) {
            toast.error(tr("اختر ملف صورة صالحًا"));
            return;
        }
        if (!(typeof file.size === "number" && Number.isFinite(file.size) && file.size > 0 && file.size <= 5 * 1024 * 1024)) {
            toast.error(tr("حجم الصورة يجب ألا يتجاوز 5 MB"));
            return;
        }
        setImageBusy(true);
        try {
            const imageBase64 = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
            const { data } = await api.post("/ai/image-search", { image_base64: imageBase64 });
            if (!isObj(data) || !safeStr(data.query, 200).trim()) throw new Error("empty image query");
            updateQueryFromAssist(data.query);
        } catch (error) {
            toast.error(errorDetail(error, tr("تعذر تحليل الصورة؛ حاول مرة أخرى")));
        } finally {
            setImageBusy(false);
            if (imageInputRef.current) imageInputRef.current.value = "";
        }
    };

    return (
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <div className="bg-[var(--surface)] rounded-3xl p-4 border border-[var(--border)] mb-5 sticky top-20 z-30 backdrop-blur-xl">
                <div className="flex items-center bg-[var(--surface-elevated)] rounded-full px-4 py-2.5 border border-[var(--border)] focus-within:border-[var(--primary)]">
                    <SearchIcon className="w-4 h-4 text-[var(--text-muted)]" />
                    <input aria-label={t("search_placeholder")} data-testid="search-page-input" value={safeQ} onChange={(e) => setQ(safeStr(e.target.value, 200))} onKeyDown={(e) => e.key === "Enter" && setSearchParams({ q: safeQ })} placeholder={t("search_placeholder")} className="bg-transparent flex-1 min-w-0 mx-3 outline-none text-sm text-[var(--text)] font-arabic-body" />
                    {imageSearchEnabled && <>
                        <input ref={imageInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(event) => searchByImage(event.target.files?.[0])} />
                        <button type="button" data-testid="image-search-btn-page" onClick={() => imageInputRef.current?.click()} disabled={imageBusy} title={tr("البحث بالصورة")} aria-label={tr("البحث بالصورة")} className="text-[var(--text-muted)] hover:text-[var(--primary)] disabled:opacity-50">{imageBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}</button>
                    </>}
                    {voiceSearchEnabled && <button type="button" data-testid="voice-search-btn-page" onClick={startVoice} className={`me-2 p-2 -my-1 text-[var(--text-muted)] hover:text-[var(--primary)] ${voiceActive ? "animate-pulse text-[var(--danger)]" : ""}`} title={tr("البحث الصوتي")} aria-label={tr("البحث الصوتي")}><Mic className="w-4 h-4" /></button>}
                </div>
                {safeVoiceMessage && <p className="mt-2 text-xs text-[var(--text-muted)] font-arabic-body">{safeVoiceMessage}</p>}
                {!safeQ && safeRecentSearches.length > 0 && (
                    <div data-testid="recent-searches" className="mt-3 flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">{tr("عمليات بحث أخيرة")}</span>
                        {safeRecentSearches.map((term) => (
                            <button key={term} type="button" onClick={() => { setQ(term); setSearchParams({ q: term }); }} className="min-h-11 px-3 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-arabic text-[var(--text)] hover:bg-[var(--primary)]/15">{term}</button>
                        ))}
                    </div>
                )}
                {/* Filter pills */}
                <div className="mt-3 flex flex-wrap gap-2 items-center">
                    <Link data-testid="search-map-link" to={`/map?${new URLSearchParams({ ...(safeQ ? { q: safeQ } : {}), ...(safeCategoryKey ? { category: safeCategoryKey } : {}), ...(safeSubcategoryKey ? { sub: safeSubcategoryKey } : {}) }).toString()}`} className="px-3 py-1.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-bold font-arabic text-[var(--text)] hover:bg-[var(--primary)]/15">{tr("عرض على الخريطة")}</Link>
                    <button data-testid="toggle-filters-btn" onClick={() => setShowFilters(s => !s)} className="px-3 py-1.5 rounded-full bg-[var(--primary)]/15 text-[var(--primary)] text-xs font-bold font-arabic hover:bg-[var(--primary)]/25">
                        {showFilters ? tr("إخفاء الفلاتر") : tr("الفلاتر")}
                    </button>
                    <select aria-label={tr("ترتيب النتائج")} data-testid="search-sort" value={safeSortBy} onChange={(e) => setSortBy(safeSort(e.target.value))} className="px-3 py-1.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs text-[var(--text)] font-arabic">
                        <option value="newest">{tr("الأحدث")}</option>
                        <option value="oldest">{tr("الأقدم")}</option>
                        <option value="price_asc">{tr("الأرخص")}</option>
                        <option value="price_desc">{tr("الأغلى")}</option>
                        <option value="popular">{tr("الأكثر مشاهدة")}</option>
                        <option value="nearest">{tr("الأقرب")}</option>
                        <option value="farthest">{tr("الأبعد")}</option>
                    </select>
                    <select aria-label={tr("الفترة")} data-testid="search-days" value={safeDaysValue} onChange={(e) => setDays(safeDays(e.target.value))} className="px-3 py-1.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs text-[var(--text)] font-arabic">
                        <option value="">{tr("كل الوقت")}</option>
                        <option value="1">{tr("آخر يوم")}</option>
                        <option value="7">{tr("آخر أسبوع")}</option>
                        <option value="30">{tr("آخر شهر")}</option>
                    </select>
                </div>
                {showFilters && (
                    <div data-testid="filter-panel" className="mt-3 space-y-3">
                        <div className="grid grid-cols-2 gap-2">
                            <input aria-label={tr("السعر من")} data-testid="filter-min" type="number" placeholder={tr("السعر من")} value={safeMinPrice} onChange={(e) => setMinPrice(strictPrice(e.target.value))} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                            <input aria-label={tr("السعر إلى")} data-testid="filter-max" type="number" placeholder={tr("السعر إلى")} value={safeMaxPrice} onChange={(e) => setMaxPrice(strictPrice(e.target.value))} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                        </div>
                        {/* Slice C trust filters */}
                        <div data-testid="trust-filters" className="rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)]/60 p-3 space-y-2">
                            <div className="text-xs font-black font-arabic text-[var(--text)]">{tr("فلاتر الثقة")}</div>
                            <div className="grid grid-cols-2 gap-2">
                                <label className="text-[11px] font-arabic font-bold text-[var(--text-muted)] space-y-1">
                                    <span className="block">{tr("نوع البائع")}</span>
                                    <select data-testid="filter-seller-type" value={safeSellerType} onChange={(e) => setSellerType(["individual","trader"].includes(e.target.value) ? e.target.value : "")} className="w-full bg-[var(--surface)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic">
                                        <option value="">{tr("كل البائعين")}</option>
                                        <option value="individual">{tr("فرد")}</option>
                                        <option value="trader">{tr("تاجر")}</option>
                                    </select>
                                </label>
                                <label className="text-[11px] font-arabic font-bold text-[var(--text-muted)] space-y-1">
                                    <span className="block">{tr("الحد الأدنى لمستوى الثقة")}</span>
                                    <select data-testid="filter-min-trust" value={safeMinTrust} onChange={(e) => setMinTrust(["contact_verified","established","trusted"].includes(e.target.value) ? e.target.value : "")} className="w-full bg-[var(--surface)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic">
                                        <option value="">{tr("أي مستوى ثقة")}</option>
                                        <option value="contact_verified">{tr("تواصل موثّق")}</option>
                                        <option value="established">{tr("بائع راسخ")}</option>
                                        <option value="trusted">{tr("بائع موثوق")}</option>
                                    </select>
                                </label>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {[
                                    ["verified-only", verifiedOnly === true, setVerifiedOnly, tr("حساب موثّق فقط")],
                                    ["photo-only", photoOnly === true, setPhotoOnly, tr("إعلانات بصور فقط")],
                                    ["real-price", hasRealPrice === true, setHasRealPrice, tr("بأسعار حقيقية فقط")],
                                ].map(([key, value, setter, label]) => (
                                    <button key={key} type="button" data-testid={`filter-${key}`} aria-pressed={value} onClick={() => setter(!value)} className={`px-3 py-1.5 rounded-full border text-xs font-bold font-arabic ${value ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <select aria-label={tr("الفئة")} data-testid="search-category" value={safeCategoryKey} onChange={(e) => { setCategoryKey(safeKey(e.target.value)); setSubcategoryKey(""); setCfFilters({}); }} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic">
                                <option value="">{tr("كل الفئات")}</option>
                                {safeCategories.filter((c) => c.key !== "all").map((c) => (
                                    <option key={c.key} value={c.key}>{c.name}</option>
                                ))}
                            </select>
                            <select aria-label={tr("الفئة الفرعية")} data-testid="search-subcategory" value={safeSubcategoryKey} disabled={!safeCategoryKey} onChange={(e) => setSubcategoryKey(safeKey(e.target.value))} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic disabled:opacity-60">
                                <option value="">{tr("الكل")}</option>
                                {(safeCategories.find((c) => c.key === safeCategoryKey)?.subcategories || []).map((sub) => (
                                    <option key={sub.key} value={sub.key}>{sub.name}</option>
                                ))}
                            </select>
                        </div>
                        {safeCategoryKey && (
                            <TaxonomyFilters
                                category={safeCategories.find((c) => c.key === safeCategoryKey)}
                                subcategory={safeSubcategoryKey}
                                value={safeCfFilters}
                                onChange={(v) => setCfFilters(safeCfObject(v))}
                                tr={tr}
                                lang={lang}
                            />
                        )}
                        {/* Canonical cascading location filter by ID */}
                        <LocationPicker country={safeCountry(country) || "SA"} value={safeLocationFilter} onChange={(v) => setLocationFilter(cleanSelection(v))} />
                        {Object.keys(safeLocationFilter).length > 0 && (
                            <div className="flex items-center gap-2 flex-wrap">
                                <span data-testid="location-filter-chip" className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)]/10 border border-[var(--primary)]/30 px-3 py-1 text-[11px] font-arabic font-bold text-[var(--text)]">
                                    {selectionPathLabel(safeLocationFilter, lang)}
                                </span>
                                <button type="button" data-testid="clear-location-filter" onClick={() => setLocationFilter({})} className="text-[11px] font-arabic text-[var(--danger)] hover:underline">
                                    {tr("مسح فلتر الموقع")}
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>

            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3">{safeQ ? `${tr("نتائج:")} "${safeQ}"` : tr("كل الإعلانات")} <span className="text-sm text-[var(--text-muted)]">({safeResults.length})</span></h2>

            {safeFuzzy && safeQ && safeResults.length > 0 && (
                <div data-testid="fuzzy-match-banner" className="mb-3 px-4 py-2.5 bg-[var(--accent)]/10 border border-[var(--accent)]/30 rounded-2xl text-sm text-[var(--text)] font-arabic-body flex items-center gap-2">
                    <SearchIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <span>{tr("لم نجد نتائج مطابقة بالضبط، عرضنا نتائج مشابهة لـ")} <strong>&ldquo;{safeQ}&rdquo;</strong></span>
                </div>
            )}

            {safeLoading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    {Array.from({ length: 10 }).map((_, i) => <div key={i} className="aspect-[4/3] rounded-2xl bg-[var(--surface-elevated)] animate-pulse"></div>)}
                </div>
            ) : safeResults.length === 0 ? (
                <div data-testid="zero-result-recovery" className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--border)]">
                    <p className="text-[var(--text-muted)] font-arabic-body">{t("no_results")}</p>
                    <p className="mt-2 text-sm text-[var(--text-muted)] font-arabic-body">{tr("جرّب توسيع البحث أو فعّل تنبيهًا ليصلك جديد الإعلانات المطابقة")}</p>
                    <div className="mt-5 flex flex-wrap justify-center gap-2">
                        {zeroResultRecovery({ query: safeQ, filters: { days: safeDaysValue, minPrice: safeMinPrice, maxPrice: safeMaxPrice, categoryKey: safeCategoryKey, subcategoryKey: safeSubcategoryKey, sellerType: safeSellerType, verifiedOnly: verifiedOnly === true, minTrust: safeMinTrust, hasRealPrice: hasRealPrice === true, photoOnly: photoOnly === true, locationFilter: safeLocationFilter, cfFilters: safeCfFilters } }).map((action) => {
                            const cls = "min-h-11 inline-flex items-center px-4 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-sm font-arabic font-bold text-[var(--text)] hover:bg-[var(--primary)]/15";
                            if (action.id === "clear_filters") return <button key={action.id} type="button" data-testid="recovery-clear-filters" onClick={clearAllFilters} className={cls}>{tr("مسح كل الفلاتر")}</button>;
                            if (action.id === "broaden") return <button key={action.id} type="button" data-testid="recovery-broaden" onClick={() => { setQ(action.query); setSearchParams({ q: action.query }); }} className={cls}>{tr("وسّع البحث")}: {action.query}</button>;
                            if (action.id === "save_alert") return <Link key={action.id} data-testid="recovery-save-alert" to={user ? action.href : `/login?returnTo=${encodeURIComponent(action.href)}`} className={cls}>{tr("نبّهني عند توفر إعلان مطابق")}</Link>;
                            if (action.id === "buy_request") return <Link key={action.id} data-testid="recovery-buy-request" to={user ? action.href : `/login?returnTo=${encodeURIComponent(action.href)}`} className={cls}>{tr("انشر طلب شراء")}</Link>;
                            return <Link key={action.id} data-testid="recovery-browse-all" to={action.href} className={cls}>{tr("تصفح كل الإعلانات")}</Link>;
                        })}
                    </div>
                </div>
            ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
                    {safeResults.map((l) => <ListingCard key={l.id} listing={l} compact showPriceAlert highlightQuery={safeQ} />)}
                </div>
            )}
            {!safeLoading && safeHasMore && safeResults.length > 0 && (
                <div className="mt-5 text-center">
                    <button type="button" data-testid="search-load-more" onClick={loadMoreResults} disabled={safeLoadingMore} className="rounded-full bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 font-arabic font-bold text-sm disabled:opacity-50">
                        {safeLoadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}
                    </button>
                </div>
            )}
        </div>
    );
}

function ClusterLayer(props) {
    const items = cleanMapItems(isObj(props) ? props.items : []);
    const onSelect = isObj(props) && typeof props.onSelect === "function" ? props.onSelect : () => {};
    const map = useMap();
    const [zoom, setZoom] = useState(() => { try { const z = map.getZoom(); return Number.isFinite(z) ? Math.min(20, Math.max(0, z)) : 6; } catch (_) { return 6; } });
    useMapEvents({ zoomend: () => { try { const z = map.getZoom(); if (Number.isFinite(z)) setZoom(Math.min(20, Math.max(0, z))); } catch (_) {} } });
    // Grid clustering (5B): cell shrinks as zoom grows; a cluster pin
    // shows the count and zooms in on tap, a single pin opens its card.
    const cell = zoom >= 14 ? 0 : 360 / Math.pow(2, zoom + 2);
    const groups = new Map();
    for (const it of items) {
        const lat = it.lat, lng = it.lng;
        const key = cell ? `${Math.floor(lat / cell)}:${Math.floor(lng / cell)}` : it.id;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(it);
    }
    return [...groups.entries()].map(([key, group]) => {
        const lat = group.reduce((a, i) => a + i.lat, 0) / group.length;
        const lng = group.reduce((a, i) => a + i.lng, 0) / group.length;
        if (group.length === 1) {
            const it = group[0];
            return (
                <Marker key={it.id} position={[lat, lng]} icon={buildHologramIcon({ price: it.price, currency: currencyLabelFor(it), category: it.category })} eventHandlers={{ click: () => onSelect(it) }}>
                    <Popup>
                        <div className="font-arabic" data-testid={`map-popup-${it.id}`}>
                            {it.images[0] && <img src={it.images[0]} alt={it.title || ""} width={320} height={96} decoding="async" className="w-full h-24 object-cover rounded-lg mb-2" loading="lazy" />}
                            <div className="font-bold text-sm">{it.title}</div>
                            {it.price > 0 && <div className="text-[var(--primary)] font-bold">{it.price.toLocaleString()} {it.currency}</div>}
                            <div className="text-xs text-[var(--text-muted)]">{[it.city, it.district].filter(Boolean).join(" - ")}</div>
                            {isObj(it.seller_trust) && it.seller_trust.badge && <div className="mt-1"><TrustBadge trust={it.seller_trust} /></div>}
                            <Link to={`/listing/${it.id}`} className="text-xs text-[var(--primary)] underline">{tr("عرض الإعلان")}</Link>
                        </div>
                    </Popup>
                </Marker>
            );
        }
        const icon = L.divIcon({
            className: "hologram-pin-wrap",
            iconSize: [44, 44],
            iconAnchor: [22, 22],
            html: `<div style="width:44px;height:44px;border-radius:9999px;background:rgba(79,182,230,.9);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:900;border:2px solid #fff;box-shadow:0 4px 14px rgba(0,0,0,.3)">${group.length}</div>`,
        });
        return (
            <Marker key={key} position={[lat, lng]} icon={icon}
                eventHandlers={{ click: () => { try { map.flyTo([lat, lng], Math.min(16, zoom + 2)); } catch (_) {} } }} />
        );
    });
}

export function MapPage() {
    const { country } = useCountry();
    const { lang } = useI18n();
    const [searchParams] = useSearchParams();
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const [myPos, setMyPos] = useState(null);
    const [categoryFilter, setCategoryFilter] = useState(safeKey(searchParams.get("category")));
    const [query, setQuery] = useState(safeStr(searchParams.get("q"), 200));
    const [categories, setCategories] = useState([]);
    const subFilter = safeKey(searchParams.get("sub"));
    const center = [24.7136, 46.6753];
    const safeItems = cleanMapItems(items);
    const safeCategoryFilter = safeKey(categoryFilter);
    const safeQuery = safeStr(query, 200);
    const safeMapCategories = cleanCategories(categories).filter((c) => c.key !== "all");
    const safeMyPos = Array.isArray(myPos) && safeLat(myPos[0]) != null && safeLng(myPos[1]) != null ? [safeLat(myPos[0]), safeLng(myPos[1])] : null;
    const safeLoadError = safeStr(loadError, 300);

    useEffect(() => {
        api.get("/meta/categories", { params: { lang } })
            .then(({ data }) => setCategories(cleanCategories(itemsOf(data)).filter((c) => c.key !== "all")))
            .catch(() => setCategories([]));
    }, [lang]);

    useEffect(() => {
        const timer = setTimeout(() => {
            const params = { limit: 500 };
            if (safeCountry(country)) params.country_code = safeCountry(country);
            if (safeCategoryFilter) params.category = safeCategoryFilter;
            if (subFilter) params.subcategory = subFilter;
            if (safeQuery.trim()) params.q = safeQuery.trim();
            setLoading(true);
            setLoadError("");
            api.get("/listings/map/nearby", { params })
                .then(({ data }) => {
                    const next = cleanMapItems(itemsOf(data));
                    setItems(next);
                    if (!Array.isArray(data) && !(isObj(data) && Array.isArray(data.items))) setLoadError(tr("تعذر قراءة بيانات الخريطة"));
                })
                .catch(() => { setItems([]); setLoadError(tr("تعذر تحميل الإعلانات على الخريطة")); })
                .finally(() => setLoading(false));
        }, 350);
        return () => clearTimeout(timer);
    }, [country, categoryFilter, subFilter, query]);

    const locate = () => {
        if (typeof navigator === "undefined" || !navigator.geolocation) { toast.error(tr("المتصفح لا يدعم تحديد الموقع")); return; }
        navigator.geolocation.getCurrentPosition(
            (pos) => { const lat = safeLat(pos && pos.coords && pos.coords.latitude), lng = safeLng(pos && pos.coords && pos.coords.longitude); if (lat != null && lng != null) setMyPos([lat, lng]); else toast.error(tr("تعذر الوصول للموقع")); },
            () => toast.error(tr("تعذر الوصول للموقع"))
        );
    };

    return (
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)]">{tr("الإعلانات على الخريطة")} <span className="text-sm text-[var(--text-muted)]">({safeItems.length})</span></h1>
                <div className="flex flex-wrap items-center gap-2">
                    <input aria-label={tr("بحث في الخريطة...")} data-testid="map-search-input" value={safeQuery} onChange={(e) => setQuery(safeStr(e.target.value, 200))} placeholder={tr("بحث في الخريطة...")} className="bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] rounded-full px-3 py-2 text-xs font-arabic outline-none focus:border-[var(--primary)]" />
                    <select aria-label={tr("الفئة")} data-testid="map-category-filter" value={safeCategoryFilter} onChange={(e) => setCategoryFilter(safeKey(e.target.value))} className="bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] rounded-full px-3 py-2 text-xs font-arabic">
                        <option value="">{tr("كل الفئات")}</option>
                        {safeMapCategories.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
                    </select>
                    <button data-testid="map-locate-btn" onClick={locate} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 font-bold text-xs flex items-center gap-1.5 font-arabic">
                        {tr("موقعي الحالي")}
                    </button>
                </div>
            </div>
            <div className="relative h-[70vh] rounded-3xl overflow-hidden border border-[var(--border)]">
                {loading && <div className="absolute z-[1000] m-3 rounded-full bg-[var(--surface)]/90 px-3 py-2 text-xs font-arabic shadow">{tr("جاري تحميل الخريطة...")}</div>}
                {safeLoadError && <div className="absolute z-[1000] left-1/2 -translate-x-1/2 mt-3 rounded-xl bg-red-50 text-red-700 px-3 py-2 text-xs font-arabic shadow">{safeLoadError}</div>}
                {!loading && !safeLoadError && safeItems.length === 0 && <div className="absolute z-[1000] left-1/2 -translate-x-1/2 mt-3 rounded-xl bg-[var(--surface)]/95 px-3 py-2 text-xs font-arabic shadow">{tr("لا توجد إعلانات بإحداثيات في هذه الدولة بعد")}</div>}
                <MapContainer center={safeMyPos || (safeItems[0] ? [safeItems[0].lat, safeItems[0].lng] : center)} zoom={safeMyPos ? 13 : (safeItems.length ? 10 : 6)} className="w-full h-full" key={safeMyPos ? safeMyPos.join(",") : "default"}>
                    <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution='&copy; OpenStreetMap' />
                    {safeMyPos && <Marker position={safeMyPos} icon={buildMyLocationIcon()}><Popup>{tr("موقعك الحالي")}</Popup></Marker>}
                    <ClusterLayer items={safeItems} onSelect={() => {}} />
                </MapContainer>
            </div>
        </div>
    );
}
