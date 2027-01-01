import { currencyLabelFor as rawCurrencyLabelFor, majorToMinor as rawMajorToMinor, minorToMajor as rawMinorToMajor } from "../lib/currency";
import { cleanMapPins, countryCenter, isTimeoutError, mapParams, MAP_BOTTOM_RESERVE } from "@/lib/reelsMap";
import { PremiumCategoryIcon } from "@/lib/categoryIcons";
import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from "react";
import { Link, useSearchParams as rawUseSearchParams } from "react-router-dom";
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
    selectionToIds as rawSelectionToIds,
    fetchSelectionById as rawFetchSelectionById, resolveLegacySelection as rawResolveLegacySelection,
} from "@/lib/locationSelection";
import TaxonomyFilters, { cfParams as rawCfParams, cfFromSearchParams as rawCfFromSearchParams, pruneCfForCategory } from "@/components/TaxonomyFilters";
import { SearchablePicker } from "@/components/TaxonomyFields";
import { LISTINGS_PAGE_LIMIT, listingPageState as rawListingPageState, nextListingPageParams as rawNextListingPageParams, appendUniqueById as rawAppendUniqueById } from "@/lib/cursorPaging";
import { cleanFacets, conditionLabelAr, facetCategoryTarget, CONDITION_VALUES } from "@/lib/searchFacets";
import { zeroResultRecovery as rawZeroResultRecovery, normalizeRecentSearches as rawNormalizeRecentSearches, pushRecentSearch as rawPushRecentSearch } from "@/lib/searchRecovery";
import { Search as SearchIcon, Mic, Loader2, BellPlus, LayoutGrid, List, X, SlidersHorizontal, LocateFixed, MapPin } from "lucide-react";
import { BottomSheet, Chip, EmptyState, ErrorState, ListingCardSkeleton } from "@/components/ui";
import { toast } from "sonner";

// MapLibre deferred: only MapPage mounts this chunk; SearchPage never fetches it.
const MapCanvas = lazy(() => import("@/components/MapCanvas"));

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
const SORT_KEYS = ["newest","oldest","price_asc","price_desc","popular","nearest","farthest","fastest_response"];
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
function safeCfObject(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 80)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (typeof v === "string") { const s = safeStr(v, 200); if (s) out[key] = s; } else if (typeof v === "number" && Number.isFinite(v)) out[key] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean") out[key] = v; else if (Array.isArray(v)) { const arr = []; for (const it of v.slice(0, 20)) { if (typeof it === "string") { const s = safeStr(it, 200); if (s && !arr.includes(s)) arr.push(s); } else if (typeof it === "number" && Number.isFinite(it) && !arr.includes(it)) arr.push(it); } if (arr.length) out[key] = arr; } else if (isObj(v)) { const range = {}; for (const b of ["min", "max"]) { const bv = v[b]; if (typeof bv === "string" && safeStr(bv, 32)) range[b] = safeStr(bv, 32); else if (typeof bv === "number" && Number.isFinite(bv)) range[b] = String(bv); } if (Object.keys(range).length) out[key] = range; } } catch (_) {} } } catch (_) {} return out; }
function cleanSelection(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 20)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (!isObj(v)) continue; const id = safeId(v.id); if (!id) continue; const node = safeDeep(v) || {}; node.id = id; node.name = safeStr(v.name, 200); if ("name_ar" in node) node.name_ar = safeStr(v.name_ar, 200); if ("name_en" in node) node.name_en = safeStr(v.name_en, 200); out[key] = node; } catch (_) {} } } catch (_) {} return out; }
function cleanUser(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.id = safeId(raw.id); } catch (_) { out.id = null; } try { out.name = safeStr(raw.name, 200); } catch (_) { out.name = ""; } try { out.email = safeStr(raw.email, 320); } catch (_) { out.email = ""; } try { out.city = safeStr(raw.city, 100); } catch (_) { out.city = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.role = safeKey(raw.role); } catch (_) { out.role = ""; } try { out.phone = safePhone(raw.phone); } catch (_) { out.phone = ""; } try { out.phone_full = safePhone(raw.phone_full); } catch (_) { out.phone_full = ""; } try { out.phone_verified = raw.phone_verified === true; } catch (_) { out.phone_verified = false; } try { out.verified = raw.verified === true; } catch (_) { out.verified = false; } try { if ("show_phone" in raw) out.show_phone = raw.show_phone === true; } catch (_) { delete out.show_phone; } try { out.location_id = safeId(raw.location_id); } catch (_) { out.location_id = null; } try { out.city_id = safeId(raw.city_id); } catch (_) { out.city_id = null; } try { if (isObj(raw.seller_trust)) { out.seller_trust = safeDeep(raw.seller_trust) || {}; out.seller_trust.score = safeNum(raw.seller_trust.score, 10000); } } catch (_) {} return out; }
function errorDetail(e, fallback) { try { const d = e && e.response && e.response.data && e.response.data.detail; return typeof d === "string" && d.trim() ? safeStr(d, 500) : fallback; } catch (_) { return fallback; } }
function useI18n() { let r = {}; try { const v = rawUseI18n(); if (isObj(v)) r = v; } catch (_) {} let lang = ""; try { lang = safeLang(r.lang); } catch (_) {} const t = (v) => { try { const x = typeof r.t === "function" ? r.t(v) : ""; return typeof x === "string" ? safeStr(x, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } }; const pickName = (o) => { try { const x = typeof r.pickName === "function" ? r.pickName(o) : ""; return safeStr(x, 300); } catch (_) { return ""; } }; const pickLabel = (o) => { try { const x = typeof r.pickLabel === "function" ? r.pickLabel(o) : ""; return safeStr(x, 300); } catch (_) { return ""; } }; return { t, tr, lang, pickName, pickLabel }; }
function useAuth() { let r = {}; try { const v = rawUseAuth(); if (isObj(v)) r = v; } catch (_) {} let user = null, loading = false; try { user = cleanUser(r.user); } catch (_) {} try { loading = r.loading === true; } catch (_) {} const logout = async (...a) => { try { if (typeof r.logout === "function") return await r.logout(...a); } catch (_) {} return undefined; }; const updateUser = (patch) => { try { if (typeof r.updateUser === "function") return r.updateUser(isObj(patch) ? (safeDeep(patch) || {}) : patch); } catch (_) {} return undefined; }; return { user, loading, logout, updateUser }; }
function useCountry() { let r = {}; try { const v = rawUseCountry(); if (isObj(v)) r = v; } catch (_) {} let country = ""; try { country = safeCountry(r.country); } catch (_) {} const setCountry = (v) => { const c = safeCountry(v); if (!c) return; try { if (typeof r.setCountry === "function") r.setCountry(c); } catch (_) {} }; const openPicker = (...a) => { try { if (typeof r.openPicker === "function") return r.openPicker(...a); } catch (_) {} return undefined; }; return { country, setCountry, openPicker }; }

function useFeatureFlag(name) { try { return rawUseFeatureFlag(safeKey(name)) === true; } catch (_) { return false; } }
function useSearchParams() { let pair = null; try { pair = rawUseSearchParams(); } catch (_) {} const rawParams = Array.isArray(pair) ? pair[0] : null; const rawSetter = Array.isArray(pair) ? pair[1] : null;
  const params = { get: (k) => { try { const v = rawParams && typeof rawParams.get === "function" ? rawParams.get(k) : null; return typeof v === "string" ? safeStr(v, 500) : null; } catch (_) { return null; } },
    entries: function* () { try { if (rawParams && typeof rawParams.entries === "function") { for (const [k, v] of rawParams.entries()) yield [k, safeStr(v, 500)]; } } catch (_) {} },
    toString: () => { try { return rawParams && typeof rawParams.toString === "function" ? rawParams.toString() : ""; } catch (_) { return ""; } } };
  const setter = (next, options) => { try { if (typeof rawSetter !== "function") return; if (isObj(next)) { const out = {}; for (const k of Object.keys(next).slice(0, 60)) { const key = /^[A-Za-z0-9_-]{1,64}$/.test(k) || /^cf\[[a-z0-9_]{1,64}\](\[(min|max)\])?$/.test(k) ? k : ""; if (key && next[k] !== "" && next[k] != null) out[key] = safeStr(String(next[k]), 500); } rawSetter(out, options && options.replace === true ? { replace: true } : undefined); } else if (typeof next === "function") rawSetter((prev) => { const v = next(prev); return isObj(v) ? safeCfObject(v) : {}; }); } catch (_) {} };
  return [params, setter]; }
function currencyLabelFor(it) { try { return safeCurrency(rawCurrencyLabelFor(cleanListing(it) || {})) || safeCurrency(it && (it.currency_code || it.currency)); } catch (_) { return ""; } }
function selectionLeaf(sel) { try { const r = rawSelectionLeaf(cleanSelection(sel)); if (!isObj(r)) return null; const id = safeId(r.id); return id ? { ...safeDeep(r), id, name: safeStr(r.name, 200) } : null; } catch (_) { return null; } }
function selectionNames(sel) { try { const r = rawSelectionNames(cleanSelection(sel)); return { city: safeStr(r && r.city, 100), district: safeStr(r && r.district, 100) }; } catch (_) { return { city: "", district: "" }; } }
function selectionPathLabel(sel, lang) { try { return safeStr(rawSelectionPathLabel(cleanSelection(sel), safeLang(lang)), 300); } catch (_) { return ""; } }
async function fetchSelectionById(id, country, lang) { const sid = safeId(id), cc = safeCountry(country); if (!sid || !cc) return {}; try { return cleanSelection(await rawFetchSelectionById(sid, cc, safeLang(lang))); } catch (_) { return {}; } }
async function resolveLegacySelection(country, city, district, lang) { const cc = safeCountry(country); if (!cc) return {}; try { return cleanSelection(await rawResolveLegacySelection(cc, safeStr(city, 100), safeStr(district, 100), safeLang(lang))); } catch (_) { return {}; } }
function cfParams(cf) { try { const r = rawCfParams(safeCfObject(cf)); const out = {}; if (isObj(r)) for (const k of Object.keys(r).slice(0, 80)) { if (!/^cf\[[a-z0-9_]{1,64}\](\[(min|max)\])?$/.test(k)) continue; const v = r[k]; if (typeof v === "string") { const x = safeStr(v, 500); if (x) out[k] = x; } else if (typeof v === "number" && Number.isFinite(v)) out[k] = v; else if (typeof v === "boolean") out[k] = v; } return out; } catch (_) { return {}; } }
function cfFromSearchParams(sp) { try { const adapter = { forEach: (fn) => { for (const [k, v] of sp.entries()) fn(v, k); } }; return safeCfObject(rawCfFromSearchParams(adapter)); } catch (_) { return {}; } }
function selectionToIds(sel) { try { const r = rawSelectionToIds(cleanSelection(sel)); const out = {}; if (isObj(r)) for (const k of ["location_id","district_id","city_id","region_id"]) { const id = safeId(r[k]); if (id) out[k] = id; } return out; } catch (_) { return {}; } }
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

export function SearchPage() {
    const [searchParams, setSearchParams] = useSearchParams();
    const { user } = useAuth();
    const { country } = useCountry();
    const { t, tr, lang } = useI18n();
    // S14: no image-search promise (server has no free provider);
    // voice only where the browser itself recognizes speech for free.
    const voiceFlag = useFeatureFlag("voice_search");
    const voiceSearchEnabled = voiceFlag &&
        typeof window !== "undefined" &&
        Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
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
    const loadMoreSentinelRef = useRef(null);
    // Params of the search currently on screen; load-more must page
    // that exact query, not half-typed filter state.
    const lastSearchParamsRef = useRef(null);
    const searchSeqRef = useRef(0);
    const [voiceActive, setVoiceActive] = useState(false);
    const voiceRef = useRef(null);
    // Header search is hidden on this page (single field), so the
    // page field carries the suggestions the header used to show.
    const [suggestions, setSuggestions] = useState([]);
    const [showSugg, setShowSugg] = useState(false);
    const suggSeqRef = useRef(0);
    // Skeleton only before the first settled load; afterwards the
    // previous results stay on screen while typing (no flicker).
    const [hasLoaded, setHasLoaded] = useState(false);
    const [voiceMessage, setVoiceMessage] = useState("");
    const [searchError, setSearchError] = useState("");
    const [didYouMean, setDidYouMean] = useState("");
    const [retryNonce, setRetryNonce] = useState(0);
    const [saveBusy, setSaveBusy] = useState(false);
    const [showFilters, setShowFilters] = useState(false);
    const [total, setTotal] = useState(null);
    // Facet counts beside the filters (server ?facets=1, first page
    // only): category/city/condition counts + price range, each
    // excluding only its own dimension.
    const [facets, setFacets] = useState(null);
    const [condition, setCondition] = useState(
        CONDITION_VALUES.includes(searchParams.get("condition"))
            ? searchParams.get("condition") : "");
    // Grid/list preference persists on device (batch 3).
    const [viewMode, setViewModeState] = useState(() => {
        try { return window.localStorage.getItem("shaary_view_mode") === "list" ? "list" : "grid"; }
        catch (_) { return "grid"; }
    });
    const setViewMode = (mode) => {
        setViewModeState(mode);
        try { window.localStorage.setItem("shaary_view_mode", mode); } catch (_) {}
    };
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
    // S32a: verifiedOnly is the seller-verified (reviewed licence)
    // filter; legacy verified_only deep links land on it.
    const [verifiedOnly, setVerifiedOnly] = useState(searchParams.get("verified_only") === "true" || searchParams.get("seller_verified_only") === "true");
    const [phoneVerifiedOnly, setPhoneVerifiedOnly] = useState(searchParams.get("phone_verified_only") === "true");
    const [confirmedDealsOnly, setConfirmedDealsOnly] = useState(searchParams.get("confirmed_deals_only") === "true");
    const [minTrust, setMinTrust] = useState(["contact_verified","established","trusted"].includes(searchParams.get("min_trust")) ? searchParams.get("min_trust") : "");
    const [hasRealPrice, setHasRealPrice] = useState(searchParams.get("has_real_price") === "true");
    const [photoOnly, setPhotoOnly] = useState(searchParams.get("photo_only") === "true");
    const [hasVideo, setHasVideo] = useState(searchParams.get("has_video") === "true");
    // Backend min_rating (avg visible seller stars, 1..5) shipped
    // with the trust filters but had no UI on either client.
    const [minRating, setMinRating] = useState(["3","3.5","4","4.5"].includes(searchParams.get("min_rating")) ? searchParams.get("min_rating") : "");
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
    const safeMinRating = ["3","3.5","4","4.5"].includes(minRating) ? minRating : "";
    const safeCfFilters = useMemo(() => safeCfObject(cfFilters), [cfFilters]);
    const safeLocationFilter = useMemo(() => cleanSelection(locationFilter), [locationFilter]);
    const safeRecentSearches = cleanRecent(recentSearches);
    const safeUserLoc = useMemo(() => (isObj(userLoc) && safeLat(userLoc.lat) != null && safeLng(userLoc.lng) != null ? { lat: safeLat(userLoc.lat), lng: safeLng(userLoc.lng) } : null), [userLoc]);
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
    useEffect(() => {
        const query = safeQ.trim();
        const seq = ++suggSeqRef.current;
        if (query.length < 2) { setSuggestions([]); return undefined; }
        // Keep the previous list visible while fetching: clearing it
        // on every keystroke made the dropdown flicker/pulse.
        const timer = setTimeout(async () => {
            try {
                const { data } = await api.get("/search/suggest", { params: { q: query, limit: 8 } });
                if (seq !== suggSeqRef.current) return;
                const rows = itemsOf(data);
                const seen = new Set(); const out = [];
                for (const row of rows) {
                    const text = safeStr(isObj(row) ? (row.query ?? row.text) : row, 200).trim();
                    if (text && !seen.has(text)) { seen.add(text); out.push(text); }
                    if (out.length >= 8) break;
                }
                setSuggestions(out);
            } catch (_) { /* keep previous suggestions; search itself still runs */ }
        }, 220);
        return () => clearTimeout(timer);
    }, [safeQ]);
    const rememberSearch = useCallback((value) => {
        if (!safeStr(value, 200).trim()) return;
        setRecentSearches((prev) => {
            const next = pushRecentSearch(prev, value);
            try { window.localStorage.setItem(recentKey, JSON.stringify(next)); } catch (_) { /* private mode */ }
            return next;
        });
    }, [recentKey]);
    const clearAllFilters = () => {
        setDays(""); setMinPrice(""); setMaxPrice(""); setCategoryKey("");
        setSubcategoryKey(""); setCfFilters({}); setSellerType("");
        setVerifiedOnly(false); setPhoneVerifiedOnly(false);
        setConfirmedDealsOnly(false); setMinTrust(""); setHasRealPrice(false);
        setPhotoOnly(false); setHasVideo(false); setMinRating(""); setCondition("");
        setLocationFilter({});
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
    }, [safeSortBy]);

    // Primitive identity for the search effect: the useAuth wrapper
    // above rebuilds `user` (cleanUser) on every render, so depending
    // on the object aborted each in-flight request on the setLoading
    // re-render and looped signed-in search in permanent loading.
    const searchUserId = user && user.id != null ? String(user.id) : null;
    const searchUserCity = safeStr(user && user.city, 100);
    useEffect(() => {
        // Debounce search input by 300ms and cancel any previous in-flight request.
        const ctrl = new AbortController();
        const seq = ++searchSeqRef.current;
        const timer = setTimeout(async () => {
            setLoading(true);
            try {
                // Backend caps /listings at 20/page; asking for the cap
                // makes a full page recognisable for load-more.
                const params = { q: safeQ.trim() || undefined, country_code: safeCountry(country) || undefined, limit: LISTINGS_PAGE_LIMIT, sort: safeSortBy, view: "card", facets: 1 };
                if (safeDaysValue) params.days = safeDaysValue;
                if (safeCategoryKey) params.category = safeCategoryKey;
                if (safeCategoryKey && safeSubcategoryKey) params.subcategory = safeSubcategoryKey;
                if (safeCategoryKey) Object.assign(params, cfParams(safeCfFilters));
                // Browse contract is minor units; the inputs are major.
                // Country-aware exponent: KWD/BHD/OMR are x1000, a
                // hardcoded x100 filtered those markets 10x off.
                // Inverted range is swapped, as the warning promises.
                const loMajor = safeMinPrice && safeMaxPrice
                    ? Math.min(Number(safeMinPrice), Number(safeMaxPrice))
                    : Number(safeMinPrice || 0);
                const hiMajor = safeMinPrice && safeMaxPrice
                    ? Math.max(Number(safeMinPrice), Number(safeMaxPrice))
                    : Number(safeMaxPrice || 0);
                if (safeMinPrice || safeMaxPrice) {
                    const loMinor = rawMajorToMinor(loMajor, safeCountry(country)) ?? Math.round(loMajor * 100);
                    if (loMinor != null && (safeMinPrice || safeMaxPrice)) params.min_price = loMinor;
                }
                if (safeMaxPrice || safeMinPrice) {
                    if (safeMaxPrice) {
                        const hiMinor = rawMajorToMinor(hiMajor, safeCountry(country)) ?? Math.round(hiMajor * 100);
                        if (hiMinor != null) params.max_price = hiMinor;
                    }
                }
                if (safeSellerType) params.seller_type = safeSellerType;
                if (verifiedOnly === true) { params.verified_only = true; params.seller_verified_only = true; }
                if (phoneVerifiedOnly === true) params.phone_verified_only = true;
                if (confirmedDealsOnly === true) params.confirmed_deals_only = true;
                if (safeMinTrust) params.min_trust = safeMinTrust;
                if (hasRealPrice === true) params.has_real_price = true;
                if (photoOnly === true) params.photo_only = true;
                if (hasVideo === true) params.has_video = true;
                if (safeMinRating) params.min_rating = safeMinRating;
                if (CONDITION_VALUES.includes(condition)) params.condition = condition;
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
                setTotal(isObj(data) && Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : null);
                setFacets(cleanFacets(data));
                setPage(1);
                setNextCursor(first.nextCursor);
                setHasMore(first.hasMore);
                setFuzzy(isObj(data) && data.fuzzy === true);
                setDidYouMean(isObj(data) ? safeStr(data.did_you_mean, 200) : "");
                setSearchError("");
                setHasLoaded(true);
                // Log a search event so the smart-notif worker can re-engage the user
                // if they bounce. Fire-and-forget; ignore errors for guests / aborts.
                if (safeQ.trim().length >= 2) {
                    rememberSearch(safeQ);
                    api.post("/search/log", { query: safeQ.trim(), country_code: safeCountry(country) || undefined, results: nextItems.length }).catch(() => {});
                    if (nextItems.length === 0) {
                        // Dialect dictionary learning from empty search.
                        api.post("/search/empty", { term: safeQ.trim(), result_count: 0, category: safeCategoryKey || undefined, city: selectionNames(safeLocationFilter).city || undefined }).catch(() => {});
                    }
                    if (!searchUserId) {
                        // Guest trending signal (distinct-actor gated
                        // server-side); signed-in users use the
                        // per-user event below instead.
                        api.post("/search/event", { q: safeQ.trim(), country_code: safeCountry(country) || undefined }).catch(() => {});
                    }
                    api.post("/users/me/search-event", {
                        query: safeQ.trim(),
                        city: selectionNames(safeLocationFilter).city || searchUserCity || "",
                        results_count: nextItems.length,
                    }).catch(() => {});
                }
            } catch (err) {
                // Explicit error + retry (S14): a network failure is
                // never rendered as "no results".
                if (seq === searchSeqRef.current &&
                    !(err && (err.name === "CanceledError" || err.code === "ERR_CANCELED"))) {
                    setSearchError(tr("تعذر تحميل النتائج. تحقق من الاتصال وحاول مرة أخرى."));
                    setHasLoaded(true);
                }
            } finally { if (seq === searchSeqRef.current) setLoading(false); }
        }, 300);
        return () => { clearTimeout(timer); ctrl.abort(); };
    }, [safeQ, searchUserId, searchUserCity, safeSortBy, safeDaysValue, safeMinPrice, safeMaxPrice, safeUserLoc, country, safeLocationFilter, safeCategoryKey, safeSubcategoryKey, safeCfFilters, safeSellerType, verifiedOnly, phoneVerifiedOnly, confirmedDealsOnly, safeMinTrust, hasRealPrice, photoOnly, hasVideo, safeMinRating, condition, retryNonce, rememberSearch, tr]);

    const loadMoreResults = async () => {
        if (safeLoading || safeLoadingMore || !safeHasMore || loadMoreInflightRef.current) return;
        const rawBase = lastSearchParamsRef.current;
        if (!isObj(rawBase)) return;
        const base = { q: safeStr(rawBase.q, 200).trim() || undefined, country_code: safeCountry(rawBase.country_code) || undefined, limit: LISTINGS_PAGE_LIMIT, sort: safeSort(rawBase.sort), view: "card" };
        if (safeDays(rawBase.days)) base.days = safeDays(rawBase.days);
        if (safeKey(rawBase.category)) base.category = safeKey(rawBase.category);
        if (base.category && safeKey(rawBase.subcategory)) base.subcategory = safeKey(rawBase.subcategory);
        if (safeInt(rawBase.min_price) > 0) base.min_price = safeInt(rawBase.min_price);
        if (safeInt(rawBase.max_price) > 0) base.max_price = safeInt(rawBase.max_price);
        if (["individual","trader"].includes(rawBase.seller_type)) base.seller_type = rawBase.seller_type;
        if (rawBase.verified_only === true || rawBase.seller_verified_only === true) { base.verified_only = true; base.seller_verified_only = true; }
        if (rawBase.phone_verified_only === true) base.phone_verified_only = true;
        if (rawBase.confirmed_deals_only === true) base.confirmed_deals_only = true;
        if (["contact_verified","established","trusted"].includes(rawBase.min_trust)) base.min_trust = rawBase.min_trust;
        if (rawBase.has_real_price === true) base.has_real_price = true;
        if (rawBase.photo_only === true) base.photo_only = true;
        if (rawBase.has_video === true) base.has_video = true;
        if (["3","3.5","4","4.5"].includes(String(rawBase.min_rating))) base.min_rating = String(rawBase.min_rating);
        // Discover audit: condition rode page 1 but was dropped from
        // the load-more rebuild, so page 2+ silently widened past
        // the chosen condition (new/used/...).
        if (CONDITION_VALUES.includes(rawBase.condition)) base.condition = rawBase.condition;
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

    useEffect(() => {
        if (!loadMoreSentinelRef.current || !safeHasMore || typeof IntersectionObserver !== "function") return undefined;
        const io = new IntersectionObserver(
            (entries) => { try { if (Array.isArray(entries) && entries[0] && entries[0].isIntersecting === true) loadMoreResults(); } catch (_) {} },
            { rootMargin: "600px" });
        io.observe(loadMoreSentinelRef.current);
        return () => io.disconnect();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [safeHasMore, safeLoadingMore, safeResults.length]);

    // Shareable URL (S14): every filter is written to the query
    // string (replace, no history spam); external navigation
    // (back/forward/shared link) flows back into state.
    const urlState = {
        ...(safeQ.trim() ? { q: safeQ.trim() } : {}),
        ...(safeSortBy !== "newest" ? { sort: safeSortBy } : {}),
        ...(safeDaysValue ? { days: safeDaysValue } : {}),
        ...(safeMinPrice ? { min: safeMinPrice } : {}),
        ...(safeMaxPrice ? { max: safeMaxPrice } : {}),
        ...(safeCategoryKey ? { category: safeCategoryKey } : {}),
        ...(safeCategoryKey && safeSubcategoryKey ? { sub: safeSubcategoryKey } : {}),
        ...(safeCategoryKey ? cfParams(safeCfFilters) : {}),
        ...(safeSellerType ? { seller_type: safeSellerType } : {}),
        ...(verifiedOnly === true ? { seller_verified_only: "true" } : {}),
        ...(verifiedOnly === true ? { verified_only: "true" } : {}),
        ...(phoneVerifiedOnly === true ? { phone_verified_only: "true" } : {}),
        ...(confirmedDealsOnly === true ? { confirmed_deals_only: "true" } : {}),
        ...(safeMinTrust ? { min_trust: safeMinTrust } : {}),
        ...(hasRealPrice === true ? { has_real_price: "true" } : {}),
        ...(photoOnly === true ? { photo_only: "true" } : {}),
        ...(hasVideo === true ? { has_video: "true" } : {}),
        ...(safeMinRating ? { min_rating: safeMinRating } : {}),
        ...(CONDITION_VALUES.includes(condition) ? { condition } : {}),
        ...(selectionLeaf(safeLocationFilter)?.id
            ? { location_id: selectionLeaf(safeLocationFilter).id } : {}),
    };
    const urlStateKey = new URLSearchParams(urlState).toString();
    const lastWrittenUrlRef = useRef(null);
    const urlSyncReadyRef = useRef(false);
    useEffect(() => {
        if (!urlSyncReadyRef.current) { urlSyncReadyRef.current = true; return; }
        if (urlStateKey === searchParams.toString()) return;
        lastWrittenUrlRef.current = urlStateKey;
        setSearchParams(urlState, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [urlStateKey]);
    useEffect(() => {
        const current = searchParams.toString();
        if (current === lastWrittenUrlRef.current ||
            current === urlStateKey) return;
        // External navigation: adopt the URL state wholesale.
        setQ(safeStr(searchParams.get("q"), 200));
        setSortBy(safeSort(searchParams.get("sort")));
        setDays(safeDays(searchParams.get("days")));
        setMinPrice(strictPrice(searchParams.get("min")));
        setMaxPrice(strictPrice(searchParams.get("max")));
        setCategoryKey(safeKey(searchParams.get("category")));
        setSubcategoryKey(safeKey(searchParams.get("sub")));
        setCfFilters(cfFromSearchParams(searchParams));
        setSellerType(["individual","trader"].includes(searchParams.get("seller_type")) ? searchParams.get("seller_type") : "");
        setVerifiedOnly(searchParams.get("verified_only") === "true" || searchParams.get("seller_verified_only") === "true");
        setPhoneVerifiedOnly(searchParams.get("phone_verified_only") === "true");
        setConfirmedDealsOnly(searchParams.get("confirmed_deals_only") === "true");
        setMinTrust(["contact_verified","established","trusted"].includes(searchParams.get("min_trust")) ? searchParams.get("min_trust") : "");
        setHasRealPrice(searchParams.get("has_real_price") === "true");
        setPhotoOnly(searchParams.get("photo_only") === "true");
        setHasVideo(searchParams.get("has_video") === "true");
        setMinRating(["3","3.5","4","4.5"].includes(searchParams.get("min_rating")) ? searchParams.get("min_rating") : "");
        setCondition(CONDITION_VALUES.includes(searchParams.get("condition")) ? searchParams.get("condition") : "");
        const locId = safeId(searchParams.get("location_id"));
        if (locId && country) {
            fetchSelectionById(locId, country, lang).then((selection) => {
                if (selection && Object.keys(cleanSelection(selection)).length) {
                    setLocationFilter(cleanSelection(selection));
                }
            }).catch(() => {});
        } else if (!locId) setLocationFilter({});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchParams.toString()]);

    const saveCurrentSearch = async () => {
        if (saveBusy) return;
        if (!user) {
            window.location.href = `/login?returnTo=${encodeURIComponent(`/search?${urlStateKey}`)}`;
            return;
        }
        setSaveBusy(true);
        try {
            const locIds = selectionToIds(safeLocationFilter);
            await api.post("/search/save", {
                q: safeQ.trim(),
                category: safeCategoryKey || null,
                subcategory: safeSubcategoryKey || null,
                city_id: locIds.city_id || null,
                region_id: locIds.region_id || null,
                district_id: locIds.district_id || null,
                location_id: locIds.location_id || null,
                min_price: safeMinPrice ? Number(safeMinPrice) : null,
                max_price: safeMaxPrice ? Number(safeMaxPrice) : null,
                seller_type: safeSellerType || null,
                verified_only: verifiedOnly === true,
                seller_verified_only: verifiedOnly === true,
                phone_verified_only: phoneVerifiedOnly === true,
                confirmed_deals_only: confirmedDealsOnly === true,
                min_trust: safeMinTrust || null,
                has_real_price: hasRealPrice === true,
                photo_only: photoOnly === true,
                has_video: hasVideo === true,
                min_rating: safeMinRating || null,
                days: safeDaysValue || null,
                sort: safeSortBy,
                custom_fields: safeCategoryKey ? safeCfFilters : {},
            });
            toast.success(tr("تم حفظ البحث. سننبهك عند ظهور نتائج جديدة."));
        } catch (err) {
            toast.error(errorDetail(err, tr("تعذر حفظ البحث. حاول مرة أخرى.")));
        } finally { setSaveBusy(false); }
    };

    const updateQueryFromAssist = (text) => {
        const query = safeStr(text, 200).trim();
        if (!query) return;
        setQ(query);
    };

    useEffect(() => () => { try { voiceRef.current?.stop?.(); } catch (_) {} }, []);
    const startVoice = () => {
        if (!voiceSearchEnabled || voiceRef.current) return;
        const SR = typeof window !== "undefined" ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
        if (!SR) { setVoiceMessage(tr("المتصفح لا يدعم البحث الصوتي")); return; }
        const locale = { ar: "ar-SA", en: "en-US", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD", fr: "fr-FR" }[safeLang(lang)] || "ar-SA";
        let r;
        try { r = new SR(); } catch (_) { setVoiceMessage(tr("تعذر تشغيل الميكروفون")); return; }
        voiceRef.current = r;
        r.lang = locale;
        r.continuous = false;
        r.interimResults = false;
        setVoiceMessage(tr("جارٍ الاستماع..."));
        setVoiceActive(true);
        r.onresult = (e) => { try { updateQueryFromAssist(e && e.results && e.results[0] && e.results[0][0] && e.results[0][0].transcript); } catch (_) {} };
        r.onerror = () => setVoiceMessage(tr("تعذر التعرف على الصوت. حاول مرة أخرى."));
        r.onend = () => { voiceRef.current = null; setVoiceActive(false); };
        try { r.start(); } catch (_) { voiceRef.current = null; setVoiceActive(false); setVoiceMessage(tr("تعذر تشغيل الميكروفون")); }
    };

    return (
        <div className="max-w-7xl mx-auto px-[14px] sm:px-6 py-3 pb-6 lg:pb-10">
            {/* Only the search row sticks (competitor pattern): recent
                searches, filter pills and active chips scroll away so
                results get the screen instead of a tall sticky card. */}
            <div data-testid="search-sticky-bar" className="bg-[var(--surface)] rounded-[20px] p-3.5 border border-[var(--border)] mb-4 shadow-sm">
                <div className="relative">
                <div className="flex items-center min-h-[52px] bg-[var(--surface)] rounded-full px-4 border-2 border-[var(--border-strong)] focus-within:border-[var(--primary-strong)] shadow-sm">
                    <SearchIcon className="w-4 h-4 text-[var(--text-muted)]" />
                    <input type="search" enterKeyHint="search" aria-label={t("search_placeholder")} data-testid="search-page-input" value={safeQ} onChange={(e) => setQ(safeStr(e.target.value, 200))} onFocus={() => setShowSugg(true)} onBlur={() => setTimeout(() => setShowSugg(false), 150)} onKeyDown={(e) => { if (e.key === "Enter") { setShowSugg(false); setRetryNonce((n) => n + 1); } if (e.key === "Escape") setShowSugg(false); }} placeholder={t("search_placeholder")} className="bg-transparent flex-1 min-w-0 mx-3 outline-none text-[16px] text-[var(--text)] font-arabic-body" />
                    {safeQ && <button type="button" data-testid="search-clear-btn" className="me-1 min-w-11 min-h-11 -my-1 rounded-full text-[var(--text-muted)] hover:bg-[var(--danger)]/10 hover:text-[var(--danger)] flex items-center justify-center" onClick={() => setQ("")} aria-label={tr("حذف البحث")}><X className="w-4 h-4" /></button>}
                    {voiceSearchEnabled && <button type="button" data-testid="voice-search-btn-page" onClick={startVoice} className={`me-2 flex min-h-11 min-w-11 items-center justify-center -my-1 text-[var(--text-muted)] hover:text-[var(--primary-text)] ${voiceActive ? "text-[var(--danger)] ring-2 ring-[var(--danger)]/40 rounded-full" : ""}`} title={tr("البحث الصوتي")} aria-label={tr("البحث الصوتي")}><Mic className="w-4 h-4" /></button>}
                </div>
                {showSugg && suggestions.length > 0 && (
                    <div data-testid="search-page-suggestions" className="absolute inset-x-0 top-full z-40 mt-2 max-h-[50vh] overflow-y-auto rounded-[20px] border border-[var(--border)] bg-[var(--surface)] py-2 shadow-2xl">
                        {suggestions.map((sug, i) => (
                            <button key={sug} type="button" data-testid={`search-page-suggest-${i}`}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => { setQ(sug); setShowSugg(false); }}
                                className="flex min-h-11 w-full items-center gap-2 truncate px-4 py-2 text-start text-sm text-[var(--text)] font-arabic-body hover:bg-[var(--primary-tint-bg)]">
                                <SearchIcon className="w-4 h-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                                <span className="truncate">{sug}</span>
                            </button>
                        ))}
                    </div>
                )}
                </div>
                {safeVoiceMessage && <p className="mt-2 text-xs text-[var(--text-muted)] font-arabic-body">{safeVoiceMessage}</p>}
                {!safeQ && safeRecentSearches.length > 0 && (
                    <div data-testid="recent-searches" className="mt-3 flex flex-wrap items-center gap-2">
                        <span className="text-[12px] font-arabic font-bold text-[var(--text-muted)]">{tr("عمليات بحث أخيرة")}</span>
                        {safeRecentSearches.map((term) => (
                            <button key={term} type="button" onClick={() => setQ(term)} className="min-h-11 px-3 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-arabic text-[var(--text)] hover:bg-[var(--primary)]/15">{term}</button>
                        ))}
                    </div>
                )}
                {/* Filter pills */}
                <div className="mt-3 flex flex-nowrap gap-2 items-center overflow-x-auto pb-1 -mx-1 px-1 [scrollbar-width:none] [&>*]:shrink-0">
                    <Link data-testid="search-map-link" to={`/map?${new URLSearchParams({ ...(safeQ ? { q: safeQ } : {}), ...(safeCategoryKey ? { category: safeCategoryKey } : {}), ...(safeSubcategoryKey ? { sub: safeSubcategoryKey } : {}) }).toString()}`} className="min-h-11 inline-flex items-center px-4 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[14px] font-bold font-arabic text-[var(--text)]">{tr("عرض على الخريطة")}</Link>
                    <button type="button" data-testid="toggle-filters-btn" aria-haspopup="dialog" aria-expanded={showFilters} onClick={() => setShowFilters(true)} className="min-h-11 px-4 rounded-full bg-[var(--primary)] text-[var(--on-primary)] text-[14px] font-bold font-arabic inline-flex items-center gap-1.5"><SlidersHorizontal className="w-4 h-4" />{tr("الفلاتر")}</button>
                    <button type="button" data-testid="save-search-btn" onClick={saveCurrentSearch} disabled={saveBusy} className="min-h-11 px-4 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[14px] font-bold font-arabic text-[var(--text)] disabled:opacity-50 inline-flex items-center gap-1.5">
                        <BellPlus className="w-4 h-4" />{saveBusy ? tr("جاري التحميل...") : tr("حفظ البحث والتنبيه")}
                    </button>
                    <select aria-label={tr("ترتيب النتائج")} data-testid="search-sort" value={safeSortBy} onChange={(e) => setSortBy(safeSort(e.target.value))} className="min-h-11 px-4 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[14px] text-[var(--text)] font-arabic">
                        <option value="newest">{tr("الأحدث")}</option>
                        <option value="oldest">{tr("الأقدم")}</option>
                        <option value="price_asc">{tr("الأرخص")}</option>
                        <option value="price_desc">{tr("الأغلى")}</option>
                        <option value="popular">{tr("الأكثر مشاهدة")}</option>
                        <option value="nearest">{tr("الأقرب")}</option>
                        <option value="farthest">{tr("الأبعد")}</option>
                        <option value="fastest_response">{tr("الأسرع ردًا")}</option>
                    </select>
                    <select aria-label={tr("الفترة")} data-testid="search-days" value={safeDaysValue} onChange={(e) => setDays(safeDays(e.target.value))} className="min-h-11 px-4 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[14px] text-[var(--text)] font-arabic">
                        <option value="">{tr("كل الوقت")}</option>
                        <option value="1">{tr("آخر يوم")}</option>
                        <option value="7">{tr("آخر أسبوع")}</option>
                        <option value="30">{tr("آخر شهر")}</option>
                    </select>
                    <span className="inline-flex rounded-full border border-[var(--border)] bg-[var(--surface)] p-1" role="group" aria-label={tr("عرض شبكة")}>
                        <button type="button" data-testid="view-grid-btn" aria-pressed={viewMode === "grid"} aria-label={tr("عرض شبكة")} onClick={() => setViewMode("grid")} className={`min-w-11 min-h-11 rounded-full inline-flex items-center justify-center ${viewMode === "grid" ? "bg-[var(--primary)] text-[var(--on-primary)]" : "text-[var(--text-muted)]"}`}><LayoutGrid className="w-5 h-5" /></button>
                        <button type="button" data-testid="view-list-btn" aria-pressed={viewMode === "list"} aria-label={tr("عرض قائمة")} onClick={() => setViewMode("list")} className={`min-w-11 min-h-11 rounded-full inline-flex items-center justify-center ${viewMode === "list" ? "bg-[var(--primary)] text-[var(--on-primary)]" : "text-[var(--text-muted)]"}`}><List className="w-5 h-5" /></button>
                    </span>
                </div>
                {/* Active filter chips: every applied filter is visible
                    and removable in one tap; removal re-runs the search
                    and rewrites the shareable URL. */}
                {(safeCategoryKey || safeMinPrice || safeMaxPrice || safeSellerType || verifiedOnly || phoneVerifiedOnly || confirmedDealsOnly || safeMinTrust || hasRealPrice || photoOnly || hasVideo || safeMinRating || CONDITION_VALUES.includes(condition) || selectionLeaf(safeLocationFilter)?.id) && (
                    <div data-testid="active-filter-chips" className="mt-3 flex flex-wrap gap-2">
                        {safeCategoryKey && <Chip selected onClick={() => { setCategoryKey(""); setSubcategoryKey(""); setCfFilters({}); }} data-testid="chip-category">{(safeCategories.find((c) => c.key === safeCategoryKey) || {}).name || safeCategoryKey}<X className="w-4 h-4" /></Chip>}
                        {(safeMinPrice || safeMaxPrice) && <Chip selected onClick={() => { setMinPrice(""); setMaxPrice(""); }} data-testid="chip-price">{safeMinPrice || "0"} - {safeMaxPrice || "∞"}<X className="w-4 h-4" /></Chip>}
                        {selectionLeaf(safeLocationFilter)?.id && <Chip selected onClick={() => setLocationFilter({})} data-testid="chip-location">{selectionPathLabel(safeLocationFilter, lang)}<X className="w-4 h-4" /></Chip>}
                        {safeSellerType && <Chip selected onClick={() => setSellerType("")} data-testid="chip-seller-type">{tr(safeSellerType === "trader" ? "تاجر" : "فرد")}<X className="w-4 h-4" /></Chip>}
                        {verifiedOnly === true && <Chip selected onClick={() => setVerifiedOnly(false)} data-testid="chip-verified">{tr("بائع موثّق فقط (ترخيص مُراجَع)")}<X className="w-4 h-4" /></Chip>}
                        {phoneVerifiedOnly === true && <Chip selected onClick={() => setPhoneVerifiedOnly(false)} data-testid="chip-phone-verified">{tr("هاتف موثّق فقط")}<X className="w-4 h-4" /></Chip>}
                        {confirmedDealsOnly === true && <Chip selected onClick={() => setConfirmedDealsOnly(false)} data-testid="chip-confirmed-deals">{tr("لديه صفقة مؤكدة على الأقل")}<X className="w-4 h-4" /></Chip>}
                        {photoOnly === true && <Chip selected onClick={() => setPhotoOnly(false)} data-testid="chip-photo">{tr("إعلانات بصور فقط")}<X className="w-4 h-4" /></Chip>}
                        {hasVideo === true && <Chip selected onClick={() => setHasVideo(false)} data-testid="chip-video">{tr("إعلانات بفيديو فقط")}<X className="w-4 h-4" /></Chip>}
                        {CONDITION_VALUES.includes(condition) && <Chip selected onClick={() => setCondition("")} data-testid="chip-condition">{tr(conditionLabelAr(condition))}<X className="w-4 h-4" /></Chip>}
                        {hasRealPrice === true && <Chip selected onClick={() => setHasRealPrice(false)} data-testid="chip-real-price">{tr("بأسعار حقيقية فقط")}<X className="w-4 h-4" /></Chip>}
                        <Chip onClick={clearAllFilters} data-testid="chip-clear-all">{tr("مسح كل الفلاتر")}</Chip>
                    </div>
                )}
            </div>
            {facets && (facets.categories.length > 0 || facets.cities.length > 0 || facets.conditions.length > 0) && (
                <div data-testid="search-facets" className="mb-4 space-y-2">
                    {facets.categories.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[12px] font-arabic font-bold text-[var(--text-muted)]">{tr("الفئات")}</span>
                            {facets.categories.slice(0, 8).map((facet) => {
                                const selected = facet.slug === safeCategoryKey || facet.slug === safeSubcategoryKey;
                                const name = (lang === "ar" ? facet.name_ar : facet.name_en || facet.name_ar) || facet.slug;
                                return (
                                    <button key={facet.slug} type="button" data-testid={`facet-category-${facet.slug}`} aria-pressed={selected}
                                        className={`min-h-11 px-3 rounded-full border text-xs font-arabic font-bold hover:opacity-90 ${selected ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}
                                        onClick={() => {
                                            if (selected) { setCategoryKey(""); setSubcategoryKey(""); setCfFilters({}); return; }
                                            const target = facetCategoryTarget(facet, safeCategories);
                                            if (target) { setCategoryKey(target.category); setSubcategoryKey(target.subcategory); setCfFilters({}); }
                                        }}>
                                        {name} <span className="opacity-70">({facet.count.toLocaleString(lang === "ar" ? "ar-EG" : "en-US")})</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                    {facets.cities.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[12px] font-arabic font-bold text-[var(--text-muted)]">{tr("المدن")}</span>
                            {facets.cities.slice(0, 8).map((facet) => {
                                const selected = selectionLeaf(safeLocationFilter)?.id === facet.id;
                                const name = (lang === "ar" ? facet.name_ar : facet.name_en || facet.name_ar) || facet.slug;
                                return (
                                    <button key={facet.slug} type="button" data-testid={`facet-city-${facet.slug}`} aria-pressed={selected}
                                        className={`min-h-11 px-3 rounded-full border text-xs font-arabic font-bold hover:opacity-90 ${selected ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}
                                        onClick={() => {
                                            if (selected) { setLocationFilter({}); return; }
                                            fetchSelectionById(facet.id, country, lang)
                                                .then((selection) => { if (selection && Object.keys(cleanSelection(selection)).length) setLocationFilter(cleanSelection(selection)); })
                                                .catch(() => {});
                                        }}>
                                        {name} <span className="opacity-70">({facet.count.toLocaleString(lang === "ar" ? "ar-EG" : "en-US")})</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                    {facets.conditions.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[12px] font-arabic font-bold text-[var(--text-muted)]">{tr("الحالة")}</span>
                            {facets.conditions.map((facet) => {
                                const selected = condition === facet.value;
                                return (
                                    <button key={facet.value} type="button" data-testid={`facet-condition-${facet.value}`} aria-pressed={selected}
                                        className={`min-h-11 px-3 rounded-full border text-xs font-arabic font-bold hover:opacity-90 ${selected ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}
                                        onClick={() => setCondition(selected ? "" : facet.value)}>
                                        {tr(conditionLabelAr(facet.value))} <span className="opacity-70">({facet.count.toLocaleString(lang === "ar" ? "ar-EG" : "en-US")})</span>
                                    </button>
                                );
                            })}
                            {facets.price.min_minor !== null && facets.price.max_minor !== null && (
                                <span data-testid="facet-price-range" className="text-[12px] font-arabic-body text-[var(--text-muted)]">
                                    {tr("نطاق الأسعار")}: {Math.round(rawMinorToMajor(facets.price.min_minor, safeCountry(country)) ?? facets.price.min_minor / 100).toLocaleString(lang === "ar" ? "ar-EG" : "en-US")} - {Math.round(rawMinorToMajor(facets.price.max_minor, safeCountry(country)) ?? facets.price.max_minor / 100).toLocaleString(lang === "ar" ? "ar-EG" : "en-US")}
                                </span>
                            )}
                        </div>
                    )}
                </div>
            )}
            <BottomSheet open={showFilters} onClose={() => setShowFilters(false)} title={tr("الفلاتر")} snapPoints={[0.92]} initialSnap={0}
                footer={(
                    <div className="flex gap-2">
                        <button type="button" data-testid="filters-clear-btn" onClick={clearAllFilters} className="min-h-12 shrink-0 whitespace-nowrap px-5 rounded-full border-2 border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] font-arabic font-bold text-sm">{tr("مسح الكل")}</button>
                        <button type="button" data-testid="filters-apply-btn" onClick={() => { if (safeMinPrice && safeMaxPrice && Number(safeMinPrice) > Number(safeMaxPrice)) { setMinPrice(safeMaxPrice); setMaxPrice(safeMinPrice); } setShowFilters(false); }} className="flex-1 min-w-0 min-h-12 whitespace-nowrap px-5 rounded-full bg-[var(--primary)] text-[var(--on-primary)] font-arabic font-bold text-sm">{tr("عرض النتائج")}</button>
                    </div>
                )}>
                    <div data-testid="filter-panel" className="space-y-3">
                        <div className="grid grid-cols-2 gap-2">
                            <input aria-label={tr("السعر من")} data-testid="filter-min" type="number" inputMode="numeric" min="0" placeholder={tr("السعر من")} value={safeMinPrice} onChange={(e) => setMinPrice(strictPrice(e.target.value))} className="min-h-12 bg-[var(--surface)] rounded-full px-4 text-sm border-2 border-[var(--border-strong)] text-[var(--text)] outline-none focus:border-[var(--primary-strong)] font-arabic-body" />
                            <input aria-label={tr("السعر إلى")} data-testid="filter-max" type="number" inputMode="numeric" min="0" placeholder={tr("السعر إلى")} value={safeMaxPrice} onChange={(e) => setMaxPrice(strictPrice(e.target.value))} className="min-h-12 bg-[var(--surface)] rounded-full px-4 text-sm border-2 border-[var(--border-strong)] text-[var(--text)] outline-none focus:border-[var(--primary-strong)] font-arabic-body" />
                        </div>
                        {safeMinPrice && safeMaxPrice && Number(safeMinPrice) > Number(safeMaxPrice) && (
                            <p data-testid="filter-price-range-warning" role="alert" className="text-[12px] font-arabic-body font-bold text-[var(--danger)]">{tr("السعر من أكبر من السعر إلى — سنبدّلهما عند عرض النتائج")}</p>
                        )}
                        {/* Slice C trust filters */}
                        <div data-testid="trust-filters" className="rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)]/60 p-3 space-y-2">
                            <div className="text-xs font-bold font-arabic text-[var(--text)]">{tr("فلاتر الثقة")}</div>
                            <p data-testid="trust-filter-meaning" className="text-[12px] leading-5 font-arabic-body text-[var(--text-muted)]">{tr("الهاتف الموثّق يعني إثبات ملكية الرقم، والبائع الموثّق يعني ترخيصًا مُراجَعًا لا تحقق هوية، والصفقة المؤكدة أكّدها الطرفان على المنصة — سجل سابق لا ضمان لصفقتك.")}</p>
                            <div className="grid grid-cols-2 gap-2">
                                <label className="text-[12px] font-arabic font-bold text-[var(--text-muted)] space-y-1">
                                    <span className="block">{tr("نوع البائع")}</span>
                                    <select data-testid="filter-seller-type" value={safeSellerType} onChange={(e) => setSellerType(["individual","trader"].includes(e.target.value) ? e.target.value : "")} className="w-full min-h-12 bg-[var(--surface)] rounded-full px-4 text-sm border-2 border-[var(--border-strong)] text-[var(--text)] outline-none font-arabic">
                                        <option value="">{tr("كل البائعين")}</option>
                                        <option value="individual">{tr("فرد")}</option>
                                        <option value="trader">{tr("تاجر")}</option>
                                    </select>
                                </label>
                                <label className="text-[12px] font-arabic font-bold text-[var(--text-muted)] space-y-1">
                                    <span className="block">{tr("الحد الأدنى لمستوى الثقة")}</span>
                                    <select data-testid="filter-min-trust" value={safeMinTrust} onChange={(e) => setMinTrust(["contact_verified","established","trusted"].includes(e.target.value) ? e.target.value : "")} className="w-full min-h-12 bg-[var(--surface)] rounded-full px-4 text-sm border-2 border-[var(--border-strong)] text-[var(--text)] outline-none font-arabic">
                                        <option value="">{tr("أي مستوى ثقة")}</option>
                                        <option value="contact_verified">{tr("تواصل موثّق")}</option>
                                        <option value="established">{tr("بائع راسخ")}</option>
                                        <option value="trusted">{tr("بائع موثوق")}</option>
                                    </select>
                                </label>
                                <label className="col-span-2 text-[12px] font-arabic font-bold text-[var(--text-muted)] space-y-1">
                                    <span className="block">{tr("الحد الأدنى لتقييم البائع")}</span>
                                    <select data-testid="filter-min-rating" value={safeMinRating} onChange={(e) => setMinRating(["3","3.5","4","4.5"].includes(e.target.value) ? e.target.value : "")} className="w-full min-h-12 bg-[var(--surface)] rounded-full px-4 text-sm border-2 border-[var(--border-strong)] text-[var(--text)] outline-none font-arabic">
                                        <option value="">{tr("أي تقييم")}</option>
                                        <option value="3">3+</option>
                                        <option value="3.5">3.5+</option>
                                        <option value="4">4+</option>
                                        <option value="4.5">4.5+</option>
                                    </select>
                                </label>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {[
                                    ["phone-verified-only", phoneVerifiedOnly === true, setPhoneVerifiedOnly, tr("هاتف موثّق فقط")],
                                    ["verified-only", verifiedOnly === true, setVerifiedOnly, tr("بائع موثّق فقط (ترخيص مُراجَع)")],
                                    ["confirmed-deals-only", confirmedDealsOnly === true, setConfirmedDealsOnly, tr("لديه صفقة مؤكدة على الأقل")],
                                    ["photo-only", photoOnly === true, setPhotoOnly, tr("إعلانات بصور فقط")],
                                    ["real-price", hasRealPrice === true, setHasRealPrice, tr("بأسعار حقيقية فقط")],
                                    ["has-video", hasVideo === true, setHasVideo, tr("إعلانات بفيديو فقط")],
                                ].map(([key, value, setter, label]) => (
                                    <button key={key} type="button" data-testid={`filter-${key}`} aria-pressed={value} onClick={() => setter(!value)} className={`min-h-11 px-4 rounded-full border text-[14px] font-bold font-arabic ${value ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <SearchablePicker testid="search-category" label={tr("الفئة")} options={[{ key: "", label: tr("كل الفئات") }, ...safeCategories.filter((c) => c.key !== "all").map((c) => ({ key: c.key, label: c.name }))]} current={safeCategoryKey} currentLabel={(safeCategories.find((c) => c.key === safeCategoryKey) || {}).name || ""} placeholder={tr("كل الفئات")} onPick={(key) => { setCategoryKey(safeKey(key)); setSubcategoryKey(""); setCfFilters({}); }} inputCls="min-h-12 w-full bg-[var(--surface-elevated)] rounded-2xl px-3.5 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic" tr={tr} />
                            <select aria-label={tr("الحالة")} data-testid="search-condition" value={CONDITION_VALUES.includes(condition) ? condition : ""} onChange={(e) => setCondition(CONDITION_VALUES.includes(e.target.value) ? e.target.value : "")} className="min-h-12 bg-[var(--surface-elevated)] rounded-2xl px-3.5 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic">
                                <option value="">{tr("كل الحالات")}</option>
                                {CONDITION_VALUES.map((value) => {
                                    const facet = facets?.conditions.find((f) => f.value === value);
                                    return <option key={value} value={value}>{tr(conditionLabelAr(value))}{facet ? ` (${facet.count})` : ""}</option>;
                                })}
                            </select>
                            <span className="col-span-2 block"><SearchablePicker testid="search-subcategory" label={tr("الفئة الفرعية")} options={[{ key: "", label: tr("الكل") }, ...(safeCategories.find((c) => c.key === safeCategoryKey)?.subcategories || []).map((sub) => ({ key: sub.key, label: sub.name }))]} current={safeSubcategoryKey} currentLabel={((safeCategories.find((c) => c.key === safeCategoryKey)?.subcategories || []).find((sub) => sub.key === safeSubcategoryKey) || {}).name || ""} placeholder={tr("الكل")} disabled={!safeCategoryKey} disabledReason={tr("اختر الفئة أولاً")} onPick={(key) => { const sub = safeKey(key); setSubcategoryKey(sub); setCfFilters((prev) => safeCfObject(pruneCfForCategory(safeCategories.find((c) => c.key === safeCategoryKey), sub, safeCfObject(prev)))); }} inputCls="min-h-12 w-full bg-[var(--surface-elevated)] rounded-2xl px-3.5 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic disabled:opacity-60" tr={tr} /></span>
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
                                <span data-testid="location-filter-chip" className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)]/10 border border-[var(--primary)]/30 px-3 py-1 text-[12px] font-arabic font-bold text-[var(--text)]">
                                    {selectionPathLabel(safeLocationFilter, lang)}
                                </span>
                                <button type="button" data-testid="clear-location-filter" onClick={() => setLocationFilter({})} className="inline-flex min-h-11 items-center px-2 text-[13px] font-arabic font-bold text-[var(--danger)] hover:underline">
                                    {tr("مسح فلتر الموقع")}
                                </button>
                            </div>
                        )}
                    </div>
            </BottomSheet>

            <h2 data-testid="search-results-count" className="font-heading font-bold text-[20px] text-[var(--text)] mb-3">{safeQ ? `${tr("نتائج:")} "${safeQ}"` : tr("كل الإعلانات")} {safeLoading && hasLoaded && <Loader2 data-testid="search-refreshing" className="inline-block w-4 h-4 ms-2 animate-spin text-[var(--text-muted)]" aria-hidden="true" />} <span className="text-sm text-[var(--text-muted)]">({total != null ? total.toLocaleString(lang === "ar" ? "ar-EG" : "en-US") : `${safeResults.length.toLocaleString(lang === "ar" ? "ar-EG" : "en-US")}${safeHasMore ? "+" : ""}`} {tr("نتيجة")})</span></h2>

            {safeFuzzy && safeQ && safeResults.length > 0 && (
                <div data-testid="fuzzy-match-banner" className="mb-3 px-4 py-2.5 bg-[var(--accent)]/10 border border-[var(--accent)]/30 rounded-2xl text-sm text-[var(--text)] font-arabic-body flex flex-wrap items-center gap-2">
                    <SearchIcon className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                    <span>{tr("هل تقصد؟")} {didYouMean ? <button type="button" data-testid="did-you-mean-btn" onClick={() => setQ(didYouMean)} className="font-bold underline">{didYouMean}</button> : null} {tr("عرضنا نتائج مشابهة لـ")} <strong>&ldquo;{safeQ}&rdquo;</strong></span>
                </div>
            )}
            {searchError && safeResults.length > 0 && (
                <div data-testid="search-error" role="alert" className="mb-3 px-4 py-3 bg-[var(--danger)]/10 border border-[var(--danger)]/40 rounded-[20px] text-sm text-[var(--danger)] font-arabic-body flex flex-wrap items-center gap-3">
                    <span>{searchError}</span>
                    <button type="button" data-testid="search-retry-btn" onClick={() => setRetryNonce((n) => n + 1)} className="min-h-11 px-4 rounded-full bg-[var(--danger)] text-[var(--on-danger)] text-[14px] font-bold font-arabic">{tr("إعادة المحاولة")}</button>
                </div>
            )}

            {safeLoading && !hasLoaded && safeResults.length === 0 ? (
                <div data-testid="search-loading-skeleton" role="status" aria-busy="true" aria-label={t("loading")} className={viewMode === "list" ? "grid grid-cols-1 gap-3" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3"}>
                    {Array.from({ length: 10 }).map((_, i) => <ListingCardSkeleton key={i} />)}
                </div>
            ) : searchError && safeResults.length === 0 ? (
                <div data-testid="search-error">
                    <ErrorState title={tr("تعذر تحميل النتائج. تحقق من الاتصال وحاول مرة أخرى.")} retryLabel={tr("إعادة المحاولة")} onRetry={() => setRetryNonce((n) => n + 1)} />
                </div>
            ) : safeResults.length === 0 && !searchError && hasLoaded ? (
                <div data-testid="zero-result-recovery" className="bg-[var(--surface)] rounded-[20px] px-5 py-2 pb-6 text-center border border-[var(--border)]"><EmptyState icon="search" title={t("no_results")} style={{ padding: "20px 12px 4px" }} />
                    <p className="mt-2 text-sm text-[var(--text-muted)] font-arabic-body">{tr("جرّب توسيع البحث أو فعّل تنبيهًا ليصلك جديد الإعلانات المطابقة")}</p>
                    <div className="mt-5 flex flex-wrap justify-center gap-2">
                        {zeroResultRecovery({ query: safeQ, filters: { days: safeDaysValue, minPrice: safeMinPrice, maxPrice: safeMaxPrice, categoryKey: safeCategoryKey, subcategoryKey: safeSubcategoryKey, sellerType: safeSellerType, verifiedOnly: verifiedOnly === true || phoneVerifiedOnly === true || confirmedDealsOnly === true, minTrust: safeMinTrust, hasRealPrice: hasRealPrice === true, photoOnly: photoOnly === true, hasVideo: hasVideo === true, minRating: safeMinRating, locationFilter: safeLocationFilter, cfFilters: safeCfFilters } }).map((action) => {
                            const cls = "min-h-11 inline-flex items-center px-4 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-sm font-arabic font-bold text-[var(--text)] hover:bg-[var(--primary)]/15";
                            if (action.id === "clear_filters") return <button key={action.id} type="button" data-testid="recovery-clear-filters" onClick={clearAllFilters} className={cls}>{tr("مسح كل الفلاتر")}</button>;
                            if (action.id === "broaden") return <button key={action.id} type="button" data-testid="recovery-broaden" onClick={() => setQ(action.query)} className={cls}>{tr("وسّع البحث")}: {action.query}</button>;
                            if (action.id === "save_alert") return <Link key={action.id} data-testid="recovery-save-alert" to={user ? action.href : `/login?returnTo=${encodeURIComponent(action.href)}`} className={cls}>{tr("نبّهني عند توفر إعلان مطابق")}</Link>;
                            if (action.id === "buy_request") return <Link key={action.id} data-testid="recovery-buy-request" to={user ? action.href : `/login?returnTo=${encodeURIComponent(action.href)}`} className={cls}>{tr("انشر طلب شراء")}</Link>;
                            return <Link key={action.id} data-testid="recovery-browse-all" to={action.href} className={cls}>{tr("تصفح كل الإعلانات")}</Link>;
                        })}
                    </div>
                </div>
            ) : (
                <div data-testid="search-results" className={viewMode === "list" ? "grid grid-cols-1 lg:grid-cols-2 gap-3" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4"}>
                    {safeResults.map((l) => <ListingCard key={l.id} listing={l} compact showPriceAlert highlightQuery={safeQ} layout={viewMode} />)}
                </div>
            )}
            {!safeLoading && safeHasMore && safeResults.length > 0 && (
                <div className="mt-5 text-center" ref={loadMoreSentinelRef}>
                    <button type="button" data-testid="search-load-more" onClick={loadMoreResults} disabled={safeLoadingMore} className="rounded-full bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 font-arabic font-bold text-sm disabled:opacity-50">
                        {safeLoadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}
                    </button>
                </div>
            )}
        </div>
    );
}

export function MapPage() {
    const { country } = useCountry();
    const { lang } = useI18n();
    const [searchParams] = useSearchParams();
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const [myPos, setMyPos] = useState(null);
    // S19: category_id is the canonical filter (the old category=<slug>
    // was silently ignored by the server). A legacy ?category=<slug>
    // link resolves to the id once categories load.
    const [categoryId, setCategoryId] = useState(safeId(searchParams.get("category_id")) || "");
    const legacyCategorySlug = safeKey(searchParams.get("category"));
    // Post-737 audit: category/search map links carry ?sub=<slug>
    // but the map dropped it, showing the whole category.
    const [subcategoryId, setSubcategoryId] = useState(safeId(searchParams.get("subcategory_id")) || "");
    const legacySubcategorySlug = safeKey(searchParams.get("sub"));
    const subResolvedRef = useRef(false);
    const [cityId, setCityId] = useState(safeId(searchParams.get("city_id")) || "");
    const [query, setQuery] = useState(safeStr(searchParams.get("q"), 200));
    const [categories, setCategories] = useState([]);
    const [cities, setCities] = useState([]);
    const [bounds, setBounds] = useState(null);
    const [radiusKm, setRadiusKm] = useState(0);
    const [minPrice, setMinPrice] = useState("");
    const [maxPrice, setMaxPrice] = useState("");
    const [tiles, setTiles] = useState(undefined);
    const [center, setCenter] = useState(null);
    const [coverage, setCoverage] = useState(null);
    const [retryNonce, setRetryNonce] = useState(0);
    const [selectedId, setSelectedId] = useState("");
    const [filtersOpen, setFiltersOpen] = useState(false);
    const cardStripRef = useRef(null);
    const safeItems = cleanMapPins(items);
    const safeQuery = safeStr(query, 200);
    const safeMapCategories = cleanCategories(categories).filter((c) => c.key !== "all" && safeId(c.id)
        && c.name !== "كل الفئات" && c.name_ar !== "كل الفئات");
    const safeMyPos = Array.isArray(myPos) && safeLat(myPos[0]) != null && safeLng(myPos[1]) != null ? [safeLat(myPos[0]), safeLng(myPos[1])] : null;
    const safeLoadError = safeStr(loadError, 300);
    const countryCenterFallback = countryCenter(country);
    const mapCenter = safeMyPos
        || (center && safeLat(center.lat) != null && safeLng(center.lng) != null
            ? [safeLat(center.lat), safeLng(center.lng)]
            : countryCenterFallback
                ? [countryCenterFallback.lat, countryCenterFallback.lng]
                : [24.7136, 46.6753]);
    const mapZoom = safeMyPos ? 13
        : (center && Number.isFinite(center.zoom) ? center.zoom
            : countryCenterFallback ? countryCenterFallback.zoom : 6);

    useEffect(() => {
        const cc = safeCountry(country) || undefined;
        api.get("/meta/categories", { params: { lang, country_code: cc } })
            .then(({ data }) => setCategories(cleanCategories(itemsOf(data)).filter((c) => c.key !== "all")))
            .catch(() => setCategories([]));
        api.get("/locations/children", { params: { country: cc, level: "adm2", limit: 200 } })
            .then(({ data }) => {
                const rows = itemsOf(data);
                setCities(rows.filter((c) => safeId(c && c.id)).slice(0, 200)
                    .map((c) => ({ id: safeId(c.id), name: safeStr(c.name_ar || c.name, 100) })));
            })
            .catch(() => setCities([]));
    }, [lang, country]);

    useEffect(() => {
        if (!safeMapCategories.length) return;
        let parent = categoryId
            ? safeMapCategories.find((c) => safeId(c.id) === safeId(categoryId))
            : null;
        if (!parent && legacyCategorySlug) {
            parent = safeMapCategories.find((c) => c.key === legacyCategorySlug) || null;
            if (parent && safeId(parent.id) && !categoryId) setCategoryId(safeId(parent.id));
        }
        if (parent && legacySubcategorySlug && !subcategoryId && !subResolvedRef.current) {
            const subMatch = (parent.subcategories || [])
                .find((s) => s.key === legacySubcategorySlug);
            if (subMatch && safeId(subMatch.id)) {
                subResolvedRef.current = true;
                setSubcategoryId(safeId(subMatch.id));
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [categories]);

    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            const near = safeMyPos && radiusKm > 0
                ? { lat: safeMyPos[0], lng: safeMyPos[1], radius_km: radiusKm } : null;
            const toMinor = (v) => {
                const n = Number(v);
                return v !== "" && Number.isFinite(n) && n >= 0
                    ? rawMajorToMinor(n, safeCountry(country)) : undefined;
            };
            const params = mapParams({
                country: safeCountry(country),
                categoryId: safeId(subcategoryId) || safeId(categoryId) || undefined,
                cityId: safeId(cityId) || undefined,
                q: safeQuery,
                bounds: near ? null : bounds,
                near,
                // Inverted range: swap instead of mapParams
                // silently dropping both bounds.
                minPriceMinor: (() => { const a = toMinor(minPrice), b = toMinor(maxPrice); return a !== undefined && b !== undefined ? Math.min(a, b) : a; })(),
                maxPriceMinor: (() => { const a = toMinor(minPrice), b = toMinor(maxPrice); return a !== undefined && b !== undefined ? Math.max(a, b) : b; })(),
            });
            setLoading(true);
            setLoadError("");
            api.get("/listings/map/nearby", { params, signal: controller.signal, timeout: 15000 })
                .then(({ data }) => {
                    if (!isObj(data) || !Array.isArray(data.items)) {
                        setItems([]);
                        setLoadError(tr("تعذر قراءة بيانات الخريطة"));
                        return;
                    }
                    setItems(cleanMapPins(data.items));
                    setTiles(isObj(data.tiles) ? data.tiles : undefined);
                    setCenter(isObj(data.center) ? data.center : null);
                    setCoverage(isObj(data.coverage) ? data.coverage : null);
                })
                .catch((err) => {
                    if (err && (err.code === "ERR_CANCELED" || err.name === "CanceledError")) return;
                    setItems([]);
                    setLoadError(isTimeoutError(err)
                        ? tr("انتهت مهلة تحميل الخريطة، تحقق من الاتصال وحاول مجددًا")
                        : tr("تعذر تحميل الإعلانات على الخريطة"));
                })
                .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        }, 350);
        return () => { clearTimeout(timer); controller.abort(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [country, categoryId, subcategoryId, cityId, query, bounds, radiusKm, minPrice, maxPrice, retryNonce]);

    const locate = () => {
        if (typeof navigator === "undefined" || !navigator.geolocation) { toast.error(tr("المتصفح لا يدعم تحديد الموقع")); return; }
        navigator.geolocation.getCurrentPosition(
            (pos) => { const lat = safeLat(pos && pos.coords && pos.coords.latitude), lng = safeLng(pos && pos.coords && pos.coords.longitude); if (lat != null && lng != null) { setMyPos([lat, lng]); if (!radiusKm) setRadiusKm(25); } else toast.error(tr("تعذر الوصول للموقع")); },
            () => { setRadiusKm(0); toast.error(tr("تعذر الوصول للموقع")); },
            { timeout: 10000 }
        );
    };

    const emptyText = coverage && coverage.active_listings > 0 && coverage.with_coordinates === 0
        ? tr("توجد إعلانات نشطة لكن بلا إحداثيات بعد")
        : tr("لا توجد إعلانات بإحداثيات مطابقة في هذه المنطقة");

    const selectedItem = safeItems.find((it) => it.id === selectedId) || null;
    const activeFilterCount = [categoryId, safeQuery, cityId, subcategoryId, minPrice, maxPrice, radiusKm > 0 && safeMyPos ? "r" : ""]
        .filter(Boolean).length;
    const mapSubcategories = (safeMapCategories
        .find((c) => safeId(c.id) === safeId(categoryId))?.subcategories || [])
        .filter((s) => safeId(s.id));
    const selectPin = (it) => {
        setSelectedId(it.id);
        const strip = cardStripRef.current;
        const card = strip && strip.querySelector(`[data-map-card="${it.id}"]`);
        if (card) card.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    };

    // Uber/Careem shape: the map owns the viewport between the top
    // bar and a hard bottom boundary above the floating bottom bar
    // (MAP_BOTTOM_RESERVE on mobile, where the bar exists; a plain
    // margin on desktop). Search + category chips float fixed over
    // the map and the map pans underneath them; secondary filters
    // live in one clean sheet; listings ride in a bottom card strip.
    // Nothing scrolls under the bottom bar.
    return (
        <div data-testid="map-page"
            className="relative mx-auto w-full max-w-[1600px] px-3 sm:px-4 pt-3 overflow-hidden"
            style={{
                // Subtract only the TopBar (65px): the old 124px
                // subtraction PLUS the 120px bottom padding below
                // double-counted the floating-bar reserve, shrinking
                // the map and clipping its filter sheet on short
                // screens. Layout no longer adds its own reserve on
                // /map (single reserve owner: this padding).
                height: "calc(100dvh - 65px - env(safe-area-inset-top, 0px))",
                paddingBottom: `calc(${MAP_BOTTOM_RESERVE}px + env(safe-area-inset-bottom, 0px))`,
            }}>
            <style>{`@media (min-width:1024px){[data-testid="map-page"]{padding-bottom:16px!important}}`}</style>
            <h1 className="sr-only">{tr("الإعلانات على الخريطة")}</h1>
            <div className="relative h-full w-full overflow-hidden rounded-[28px] border border-[var(--border)] shadow-sm" data-testid="map-frame">
                <Suspense fallback={<div className="w-full h-full bg-[var(--surface-elevated)]" aria-busy="true" />}>
                    <MapCanvas items={safeItems} myPos={safeMyPos} center={mapCenter} zoom={mapZoom} tiles={tiles}
                        selectedId={selectedId} onPinSelect={selectPin}
                        onBoundsChange={(b) => setBounds((prev) => {
                            const key = (x) => x ? [x.min_lat, x.max_lat, x.min_lng, x.max_lng].map((v) => Number(v).toFixed(4)).join(",") : "";
                            return key(prev) === key(b) ? prev : b;
                        })} />
                </Suspense>

                {/* Fixed search pill + filters button (map pans under) */}
                <div className="absolute inset-x-3 top-3 z-[1000] flex items-center gap-2 sm:inset-x-4 sm:top-4">
                    <label className="flex min-h-[52px] flex-1 items-center gap-2.5 rounded-full border border-[var(--border)] bg-[var(--surface)]/95 px-4 shadow-lg backdrop-blur">
                        <SearchIcon className="h-5 w-5 shrink-0 text-[var(--primary-text)]" aria-hidden="true" />
                        <input aria-label={tr("بحث في الخريطة...")} data-testid="map-search-input" value={safeQuery}
                            onChange={(e) => setQuery(safeStr(e.target.value, 200))}
                            placeholder={tr("بحث في الخريطة...")}
                            className="min-w-0 flex-1 bg-transparent text-[15px] font-arabic text-[var(--text)] outline-none placeholder:text-[var(--text-muted)]" />
                        {safeQuery && (
                            <button type="button" aria-label={tr("مسح")} data-testid="map-search-clear"
                                onClick={() => setQuery("")}
                                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)]">
                                <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                        )}
                    </label>
                    <button type="button" data-testid="map-filters-btn" aria-expanded={filtersOpen}
                        aria-label={tr("الفلاتر")} onClick={() => setFiltersOpen((o) => !o)}
                        className="relative flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]/95 text-[var(--text)] shadow-lg backdrop-blur">
                        <SlidersHorizontal className="h-5 w-5" aria-hidden="true" />
                        {activeFilterCount > 0 && (
                            <span className="absolute -top-1 -end-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--primary)] px-1 text-[12px] font-black text-[var(--on-primary)]">{activeFilterCount}</span>
                        )}
                    </button>
                </div>

                {/* Category chips row, fixed under the search pill */}
                <div className="absolute inset-x-0 top-[76px] z-[1000] sm:top-[84px]">
                    <div className="flex snap-x gap-2 overflow-x-auto px-3 pb-1 pe-8 sm:px-4 sm:pe-10 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                        role="listbox" aria-label={tr("الفئة")} data-testid="map-category-chips">
                        <button type="button" role="option" aria-selected={!categoryId}
                            data-testid="map-category-all" onClick={() => { setCategoryId(""); setSubcategoryId(""); }}
                            className={`flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-4 text-[13px] font-bold font-arabic shadow-md backdrop-blur border ${!categoryId ? "bg-[var(--brand-black)] text-[var(--on-media)] border-transparent" : "bg-[var(--surface)]/95 text-[var(--text)] border-[var(--border)]"}`}>
                            {tr("كل الفئات")}
                        </button>
                        {safeMapCategories.map((c) => (
                            <button key={c.id} type="button" role="option"
                                aria-selected={safeId(categoryId) === safeId(c.id)}
                                data-testid={`map-category-${c.key}`} onClick={() => { setCategoryId(c.id); setSubcategoryId(""); }}
                                className={`flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-bold font-arabic shadow-md backdrop-blur border ${safeId(categoryId) === safeId(c.id) ? "bg-[var(--brand-black)] text-[var(--on-media)] border-transparent" : "bg-[var(--surface)]/95 text-[var(--text)] border-[var(--border)]"}`}>
                                <PremiumCategoryIcon categoryKey={c.key} size={17} />
                                {c.name}
                            </button>
                        ))}
                    </div>
                </div>

                {/* Clean secondary filters sheet */}
                {filtersOpen && (
                    <div role="dialog" aria-label={tr("الفلاتر")} className="absolute inset-x-3 top-[132px] z-[1001] flex max-h-[calc(100%-144px)] flex-col overflow-hidden rounded-[24px] border border-[var(--border)] bg-[var(--surface)]/97 shadow-2xl backdrop-blur sm:inset-x-auto sm:start-4 sm:w-[380px]"
                        data-testid="map-filters-sheet">
                        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-2">
                            <span className="font-arabic text-[15px] font-black text-[var(--text)]">{tr("الفلاتر")}</span>
                            <span className="flex items-center">
                            <button type="button" data-testid="map-filters-clear"
                                onClick={() => { setCityId(""); setCategoryId(""); setSubcategoryId(""); setQuery(""); setMinPrice(""); setMaxPrice(""); setRadiusKm(0); }}
                                className="min-h-11 rounded-full px-3 text-[13px] font-bold font-arabic text-[var(--primary-text)]">
                                {tr("مسح كل الفلاتر")}
                            </button>
                            <button type="button" data-testid="map-filters-close" aria-label={tr("إغلاق")}
                                onClick={() => setFiltersOpen(false)}
                                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text)]">
                                <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                            </span>
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-2">
                        <div className="grid grid-cols-2 gap-2.5">
                            <select aria-label={tr("الفئة الفرعية")} data-testid="map-subcategory-filter" value={safeId(subcategoryId) || ""} onChange={(e) => setSubcategoryId(safeId(e.target.value) || "")} disabled={!mapSubcategories.length} className="col-span-2 min-h-12 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3.5 text-[14px] font-arabic text-[var(--text)] disabled:opacity-60">
                                <option value="">{tr("الكل")}</option>
                                {mapSubcategories.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </select>
                            <select aria-label={tr("المدينة")} data-testid="map-city-filter" value={safeId(cityId) || ""} onChange={(e) => setCityId(safeId(e.target.value) || "")} className="col-span-2 min-h-12 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3.5 text-[14px] font-arabic text-[var(--text)]">
                                <option value="">{tr("كل المدن")}</option>
                                {cities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                            <input aria-label={tr("أدنى سعر")} data-testid="map-min-price" type="number" inputMode="numeric" min="0" value={minPrice} onChange={(e) => setMinPrice(e.target.value.slice(0, 12))} placeholder={tr("أدنى سعر")} className="min-h-12 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3.5 text-[14px] font-arabic text-[var(--text)] outline-none" />
                            <input aria-label={tr("أعلى سعر")} data-testid="map-max-price" type="number" inputMode="numeric" min="0" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value.slice(0, 12))} placeholder={tr("أعلى سعر")} className="min-h-12 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3.5 text-[14px] font-arabic text-[var(--text)] outline-none" />
                            <select aria-label={tr("نطاق المسافة")} data-testid="map-radius-filter" value={radiusKm} onChange={(e) => { const km = Number(e.target.value) || 0; setRadiusKm(km); if (km > 0 && !safeMyPos) locate(); }} className="col-span-2 min-h-12 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3.5 text-[14px] font-arabic text-[var(--text)]">
                                <option value={0}>{tr("كل المسافات")}</option>
                                {[5, 10, 25, 50, 100].map((km) => <option key={km} value={km}>{km} {tr("كم")}</option>)}
                            </select>
                        </div>
                        </div>
                        <div className="shrink-0 border-t border-[var(--border)] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                        <button type="button" data-testid="map-filters-apply" onClick={() => setFiltersOpen(false)}
                            className="min-h-12 w-full whitespace-nowrap rounded-full bg-[var(--primary)] font-arabic text-[15px] font-black text-[var(--on-primary)]">
                            {tr("عرض النتائج")} ({safeItems.length})
                        </button>
                        </div>
                    </div>
                )}

                {/* Locate + count, above the card strip */}
                <button type="button" data-testid="map-locate-btn" onClick={locate}
                    aria-label={tr("موقعي الحالي")}
                    className={`absolute end-3 ${safeItems.length > 0 ? "bottom-[132px]" : "bottom-3"} z-[1000] flex h-[52px] w-[52px] items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--primary-text)] shadow-lg sm:end-4`}>
                    <LocateFixed className="h-6 w-6" aria-hidden="true" />
                </button>
                <span data-testid="map-count"
                    className={`absolute start-3 ${safeItems.length > 0 ? "bottom-[132px]" : "bottom-3"} z-[1000] flex min-h-11 items-center rounded-full bg-[var(--brand-black)] px-3.5 py-2 text-[12px] font-black font-arabic text-[var(--on-media)] shadow-lg sm:start-4`}>
                    {safeItems.length} {tr("إعلان على الخريطة")}
                </span>
                {coverage && (
                    <span className="sr-only" data-testid="map-coverage">
                        {tr("إعلانات بإحداثيات")}: {safeInt(coverage.with_coordinates)} / {safeInt(coverage.active_listings)}
                    </span>
                )}

                {loading && !filtersOpen && <div className="absolute z-[1002] start-1/2 top-[132px] w-max max-w-[calc(100%-24px)] -translate-x-1/2 rtl:translate-x-1/2 rounded-2xl bg-[var(--surface)] px-4 py-2 text-center text-xs font-arabic shadow-lg" role="status">{tr("جاري تحميل الخريطة...")}</div>}
                {safeLoadError && !filtersOpen && (
                    <div className="absolute z-[1002] start-1/2 top-[132px] flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 rtl:translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-2xl bg-[var(--danger)] px-4 py-2.5 text-center text-xs font-bold font-arabic text-[var(--on-danger)] shadow-lg" role="alert" data-testid="map-error">
                        <span>{safeLoadError}</span>
                        <button type="button" data-testid="map-retry-btn" onClick={() => setRetryNonce((n) => n + 1)} className="inline-flex min-h-11 items-center px-2 font-black underline">{tr("إعادة المحاولة")}</button>
                    </div>
                )}
                {!loading && !safeLoadError && !filtersOpen && safeItems.length === 0 && (
                    <div className="absolute z-[1002] start-1/2 top-[132px] w-max max-w-[calc(100%-24px)] -translate-x-1/2 rtl:translate-x-1/2 rounded-2xl bg-[var(--surface)] px-4 py-2.5 text-center text-xs font-bold font-arabic text-[var(--text)] shadow-lg" data-testid="map-empty">{emptyText}</div>
                )}

                {/* Bottom listing card strip (selected pin syncs here) */}
                {safeItems.length > 0 && (
                    <div ref={cardStripRef} data-testid="map-pin-list"
                        className="absolute inset-x-0 bottom-3 z-[1000] flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-3 pb-1 pe-8 sm:px-4 sm:pe-10 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                        {safeItems.slice(0, 30).map((it) => (
                            <Link key={it.id} to={`/listing/${encodeURIComponent(it.id)}`}
                                data-map-card={it.id} data-testid={`map-card-${it.id}`}
                                onClick={() => setSelectedId(it.id)}
                                aria-current={selectedItem && selectedItem.id === it.id ? "true" : undefined}
                                className={`flex w-[272px] shrink-0 snap-center items-stretch gap-3 overflow-hidden rounded-[22px] border bg-[var(--surface)]/97 p-2.5 shadow-xl backdrop-blur ${selectedId === it.id ? "border-[var(--primary)] ring-2 ring-[var(--primary)]/40" : "border-[var(--border)]"}`}>
                                {it.image ? (
                                    <img src={it.image} alt="" loading="lazy"
                                        className="h-[76px] w-[76px] shrink-0 rounded-2xl object-cover" />
                                ) : (
                                    <span className="flex h-[76px] w-[76px] shrink-0 items-center justify-center rounded-2xl bg-[var(--primary-tint-bg)] text-[var(--primary-text)]">
                                        <PremiumCategoryIcon categoryKey={it.category} size={34} />
                                    </span>
                                )}
                                <span className="flex min-w-0 flex-1 flex-col justify-center gap-1 py-0.5">
                                    {it.is_demo ? (
                                        <span className="w-fit rounded-full bg-[var(--warning)] px-2 py-0.5 text-[12px] font-black font-arabic text-[var(--on-warning)]">{tr("عيّنة للعرض — ليست للبيع")}</span>
                                    ) : null}
                                    <span className="truncate text-[14px] font-bold font-arabic text-[var(--text)]">{it.title}</span>
                                    <span className="text-[15px] font-black text-[var(--primary-text)]">
                                        {it.price != null && it.price > 0 ? `${it.price.toLocaleString()} ${it.currency_code}` : tr("السعر عند التواصل")}
                                    </span>
                                    <span className="flex items-center gap-1 truncate text-[12px] font-arabic text-[var(--text-muted)]">
                                        <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                        {[it.city, it.distance_km != null ? `${it.distance_km} ${tr("كم")}` : ""].filter(Boolean).join(" · ")}
                                    </span>
                                </span>
                            </Link>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
