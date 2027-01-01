import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import api from "@/lib/api";
import ListingCard from "@/components/listings/ListingCard";
import { PageSEO } from "@/components/SEO";
import { useI18n as rawUseI18n } from "@/contexts/I18nContext";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { nodeLabel as rawNodeLabel, selectionFromPath as rawSelectionFromPath, selectionLeaf as rawSelectionLeaf } from "@/lib/locationSelection";
import {
    factCapsule as rawFactCapsule, landingGate as rawLandingGate, landingFromEndpoint as rawLandingFromEndpoint, fillTemplate as rawFillTemplate,
    catalogSlug as rawCatalogSlug, entryBySlug as rawEntryBySlug,
} from "@/lib/intentFacts";
import { LISTINGS_PAGE_LIMIT, listingPageState as rawListingPageState, nextListingPageParams as rawNextListingPageParams, appendUniqueById as rawAppendUniqueById } from "@/lib/cursorPaging";

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; if (typeof v === "string" && !/^\d{1,15}(\.\d{1,4})?$/.test(v.trim())) return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeInt(v, max = 1e9) { return Math.floor(safeNum(v, max)); }
function priceOrNull(v) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return null; if (typeof v === "string" && !/^\d{1,15}(\.\d{1,4})?$/.test(v.trim())) return null; const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.min(n, 1e15) : null; } catch (_) { return null; } }
function isBadKey(s) { return s === "__proto__" || s === "constructor" || s === "prototype"; }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && !isBadKey(s) ? s : null; } catch (_) { return null; } }
function safeKey(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && !isBadKey(s) ? s : ""; } catch (_) { return ""; } }
function safeParam(v) { try { const s = safeStr(v, 100).trim(); if (!s || isBadKey(s) || /[\/\\?#:\u0000-\u001f\u007f]/.test(s) || s.includes("..") || /^javascript/i.test(s)) return ""; return s; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function safeUrl(v) { try { const s = safeStr(v, 2048).trim(); if (!s || /[\s\\]/.test(s)) return ""; if (s.startsWith("/") && !s.startsWith("//")) return s; const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : ""; } catch (_) { return ""; } }
function safeInternalPath(v) { try { const s = safeStr(v, 2048).trim(); return s.startsWith("/") && !s.startsWith("//") && !s.includes("//") && !/[\s\\]/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeDateTime(v) { try { const s = safeStr(v, 64).trim(); if (!s) return null; const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); const d = new Date(s); if (Number.isNaN(d.getTime())) return null; if (m) { const chk = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); if (chk.getUTCFullYear() !== +m[1] || chk.getUTCMonth() !== +m[2] - 1 || chk.getUTCDate() !== +m[3]) return null; } return d.toISOString(); } catch (_) { return null; } }
const COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];
function safeCountry(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return COUNTRIES.includes(s) ? s : ""; } catch (_) { return ""; } }
function safeLang(v) { try { const s = typeof v === "string" ? v.trim() : ""; return /^[a-z]{2}(-[A-Za-z]{2})?$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeCurrency(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return /^[A-Z]{3}$/.test(s) ? s : ""; } catch (_) { return ""; } }
const KINDS = ["city", "city-category", "make-model", "city-make-model", "jobs-segment", "jobs-city"];
function safeKindValue(v) { try { return typeof v === "string" && KINDS.includes(v) ? v : "city"; } catch (_) { return "city"; } }
function safeDeep(v, depth = 0) { try { if (typeof v === "string") return safeStr(v, 1000); if (typeof v === "number") return Number.isFinite(v) ? Math.max(-1e15, Math.min(v, 1e15)) : 0; if (typeof v === "boolean" || v === null) return v; if (depth >= 4) return null; if (Array.isArray(v)) { const out = []; for (const it of v.slice(0, 100)) { try { out.push(safeDeep(it, depth + 1)); } catch (_) { out.push(null); } } return out; } if (isObj(v)) { const out = {}; for (const k of Object.keys(v).slice(0, 100)) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(k) || isBadKey(k)) continue; try { out[k] = safeDeep(v[k], depth + 1); } catch (_) {} } return out; } return null; } catch (_) { return null; } }
function cleanList(raw, cleaner, cap = 200) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, cap)) { let c = null; try { c = cleaner(it); } catch (_) { c = null; } const key = c && (c.id || c.key); if (c && key && !seen.has(key)) { seen.add(key); out.push(c); } } return out; }
function safeCursor(v) { try { const s = typeof v === "string" ? v : ""; return s.length >= 1 && s.length <= 1024 && !/[\s\\\u0000-\u001f\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff]/.test(s) && !isBadKey(s) ? s : null; } catch (_) { return null; } }
function cleanImages(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 20)) { const u = safeUrl(it); if (u && !seen.has(u)) { seen.add(u); out.push(u); if (out.length >= 10) break; } } return out; }
function cleanListing(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; out.slug = safeKey(raw.slug); out.title = safeStr(raw.title, 500); out.description = safeStr(raw.description, 2000); out.city = safeStr(raw.city, 100); out.category = safeKey(raw.category); out.subcategory = safeKey(raw.subcategory); try { if ("price" in raw) out.price = safeNum(raw.price); } catch (_) { delete out.price; } try { out.images = cleanImages(raw.images); } catch (_) { out.images = []; } for (const f of ["image_url", "cover_image", "thumbnail", "image"]) { try { if (f in raw) out[f] = safeUrl(raw[f]); } catch (_) { delete out[f]; } } for (const f of ["created_at", "updated_at"]) { try { if (f in raw) out[f] = safeDateTime(raw[f]); } catch (_) { out[f] = null; } } try { if ("currency" in raw) out.currency = safeCurrency(raw.currency); } catch (_) { delete out.currency; } try { if ("country_code" in raw) out.country_code = safeCountry(raw.country_code); } catch (_) { delete out.country_code; } return out; }
function cleanListings(raw) { return cleanList(raw, cleanListing, 200); }
function cleanSubcategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; out.label = safeStr(raw.label, 200); out.name = safeStr(raw.name, 200); return out; }
function cleanCategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; out.label = safeStr(raw.label, 200); out.name = safeStr(raw.name, 200); try { out.subcategories = cleanList(raw.subcategories, cleanSubcategory, 100); } catch (_) { out.subcategories = []; } return out; }
function cleanCategories(raw) { return cleanList(raw, cleanCategory, 200); }
function cleanEntry(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; out.key = safeParam(raw.key); out.slug = safeKey(raw.slug); out.label = safeStr(raw.label, 200); out.label_ar = safeStr(raw.label_ar, 200); out.name = safeStr(raw.name, 200); return (out.key || out.slug || out.label || out.name) ? out : null; }
function cleanEntries(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 500)) { let c = null; try { c = cleanEntry(it); } catch (_) { c = null; } if (!c) continue; const k = c.key || c.slug || c.label || c.name; if (seen.has(k)) continue; seen.add(k); out.push(c); } return out; }
function cleanNode(raw, requireId) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (requireId && !id) return null; const out = safeDeep(raw) || {}; if (id) out.id = id; else delete out.id; out.country = safeCountry(raw.country || raw.country_code); out.label = safeStr(raw.label, 200); out.name = safeStr(raw.name, 200); out.slug = safeKey(raw.slug); return out; }
function cleanNodes(raw) { return cleanList(raw, (n) => cleanNode(n, true), 200); }
function cleanLinks(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 60)) { try { if (!isObj(it)) continue; const href = safeInternalPath(it.href || it.path || it.to); if (!href || seen.has(href)) continue; seen.add(href); out.push({ href, label: safeStr(it.label, 200) }); } catch (_) {} } return out; }
function cleanAlternates(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 50)) { try { if (!isObj(it)) continue; const lang = it.lang === "x-default" ? "x-default" : safeLang(it.lang); const path = safeInternalPath(it.path || it.href); if (!lang || !path) continue; const k = lang + "|" + path; if (seen.has(k)) continue; seen.add(k); out.push({ lang, path }); } catch (_) {} } return out; }
function cleanGate(raw) { const out = isObj(raw) ? (safeDeep(raw) || {}) : {}; let state = ""; try { const st = safeStr(raw && raw.state, 50); state = /^[a-z][a-z_-]*$/i.test(st) ? st : ""; } catch (_) { state = ""; } out.state = state; try { out.indexable = isObj(raw) && raw.indexable === true; } catch (_) { out.indexable = false; } return out; }
function cleanCapsule(raw, fallbackCount) { const r = isObj(raw) ? raw : {}; const out = safeDeep(r) || {}; try { const c = priceOrNull(r.count); out.count = c == null ? safeInt(fallbackCount) : Math.floor(Math.min(c, 1e9)); } catch (_) { out.count = safeInt(fallbackCount); } try { out.sampleSize = safeInt(r.sampleSize); } catch (_) { out.sampleSize = 0; } try { out.pricedCount = safeInt(r.pricedCount); } catch (_) { out.pricedCount = 0; } for (const f of ["priceMin", "priceMax", "priceMedian"]) { try { out[f] = priceOrNull(r[f]); } catch (_) { out[f] = null; } } try { out.currency = safeCurrency(r.currency); } catch (_) { out.currency = ""; } try { out.updatedAt = safeDateTime(r.updatedAt); } catch (_) { out.updatedAt = null; } try { out.statsKind = (r.statsKind === "price" || r.statsKind === "salary") ? r.statsKind : null; } catch (_) { out.statsKind = null; } try { out.sampleTruncated = r.sampleTruncated === true; } catch (_) { out.sampleTruncated = false; } if (out.priceMin != null && out.priceMax != null && out.priceMin > out.priceMax) { out.priceMin = null; out.priceMax = null; } return out; }
function cleanLabels(raw) { const r = isObj(raw) ? raw : {}; const out = {}; for (const k of ["brand", "model", "sector", "sector_key", "city", "heading", "category"]) { try { out[k] = safeStr(r[k], k === "heading" ? 500 : 200); } catch (_) { out[k] = ""; } } return out; }
function cleanLanding(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; const cap = cleanCapsule(raw); Object.assign(out, cap); try { out.gate = cleanGate(raw.gate); } catch (_) { out.gate = cleanGate(null); } try { out.canonicalPath = safeInternalPath(raw.canonicalPath); } catch (_) { out.canonicalPath = ""; } try { out.alternates = cleanAlternates(raw.alternates); } catch (_) { out.alternates = []; } const sib = (() => { try { return isObj(raw.siblings) ? raw.siblings : {}; } catch (_) { return {}; } })(); out.siblings = { categories: cleanLinks(sib.categories), cities: cleanLinks(sib.cities), models: cleanLinks(sib.models), sectors: cleanLinks(sib.sectors) }; try { out.labels = cleanLabels(raw.labels); } catch (_) { out.labels = cleanLabels(null); } try { out.countryCode = safeCountry(raw.countryCode || raw.country_code); } catch (_) { out.countryCode = ""; } try { out.cityId = safeId(raw.cityId) || ""; } catch (_) { out.cityId = ""; } try { out.capsuleTextAr = safeStr(raw.capsuleTextAr, 2000); } catch (_) { out.capsuleTextAr = ""; } return out; }
function dataOf(res) { try { return isObj(res) || Array.isArray(res) ? res.data : undefined; } catch (_) { return undefined; } }
function entriesOf(data) { try { return isObj(data) ? data.entries : undefined; } catch (_) { return undefined; } }
function totalOf(data, fallback) { try { const t = isObj(data) ? data.total : undefined; if (typeof t === "boolean" || t == null || typeof t === "object") return safeInt(fallback); if (typeof t === "string" && !/^\d{1,15}$/.test(t.trim())) return safeInt(fallback); const n = Number(t); return Number.isFinite(n) && n > 0 ? Math.floor(Math.min(n, 1e9)) : safeInt(fallback); } catch (_) { return safeInt(fallback); } }
function safeApiGet(path, config) { try { return Promise.resolve(api.get(path, config)); } catch (e) { return Promise.reject(e); } }
function langParams(lang, extra) { const out = {}; if (safeLang(lang)) out.lang = safeLang(lang); if (isObj(extra)) for (const k of Object.keys(extra)) { try { if (extra[k] !== undefined && extra[k] !== "") out[k] = extra[k]; } catch (_) {} } return out; }
function safeOrigin() { try { const o = safeUrl(typeof window !== "undefined" && window.location ? window.location.origin : ""); return o ? o.replace(/\/+$/, "") : ""; } catch (_) { return ""; } }
function useSafeParams() { const raw = useParams(); const get = (k) => { try { return isObj(raw) ? raw[k] : ""; } catch (_) { return ""; } }; return { slug: safeKey(get("slug")), brand: safeKey(get("brand")), model: safeKey(get("model")), sector: safeKey(get("sector")), categoryKey: safeKey(get("categoryKey") || get("category")), category: safeKey(get("category")) }; }
function useSafeSearchParams() { const raw = useSearchParams(); const sp = { get: (k) => { try { const first = Array.isArray(raw) ? raw[0] : raw; return first && typeof first.get === "function" ? safeStr(first.get(k), 200) : ""; } catch (_) { return ""; } } }; return [sp, () => {}]; }
function useI18n() { let raw = {}; try { const r = rawUseI18n(); raw = isObj(r) ? r : {}; } catch (_) { raw = {}; } const rawTrFn = (() => { try { return typeof raw.tr === "function" ? raw.tr : (typeof raw.t === "function" ? raw.t : null); } catch (_) { return null; } })(); const tr = (v) => { try { const r = rawTrFn ? rawTrFn(v) : ""; return typeof r === "string" && r ? safeStr(r, 2000) : safeStr(v, 2000); } catch (_) { return safeStr(v, 2000); } }; const pickName = (obj) => { try { const fn = typeof raw.pickName === "function" ? raw.pickName : null; const r = fn ? fn(obj) : ""; if (typeof r === "string" && r) return safeStr(r, 300); } catch (_) {} try { if (isObj(obj)) return safeStr(obj.label, 300) || safeStr(obj.name, 300) || safeStr(obj.label_ar, 300) || safeStr(obj.name_ar, 300) || safeStr(obj.title, 300); } catch (_) {} return ""; }; let lang = ""; try { lang = safeLang(raw.lang); } catch (_) { lang = ""; } return { tr, pickName, lang }; }
function useCountry() { try { const r = rawUseCountry(); if (typeof r === "string") return { country: safeCountry(r) }; return { country: isObj(r) ? safeCountry(r.country) : "" }; } catch (_) { return { country: "" }; } }
function nodeLabel(node, lang) { const clean = cleanNode(node, false); if (!clean) return ""; try { const r = rawNodeLabel(clean, safeLang(lang)); if (typeof r === "string" && r) return safeStr(r, 300); } catch (_) {} return safeStr(clean.label, 300) || safeStr(clean.name, 300); }
function selectionFromPath(data) { const nodes = cleanNodes(data); let raw = null; try { raw = rawSelectionFromPath(nodes); } catch (_) { raw = null; } if (Array.isArray(raw)) return cleanNodes(raw); if (isObj(raw)) { const out = safeDeep(raw) || {}; try { out.nodes = cleanNodes(raw.nodes || raw.path || nodes); } catch (_) { out.nodes = nodes; } try { out.leaf = cleanNode(raw.leaf || raw.node, false); } catch (_) { out.leaf = null; } return out; } return nodes; }
function selectionLeaf(sel) { let raw = null; try { raw = rawSelectionLeaf(sel); } catch (_) { raw = null; } const clean = cleanNode(raw, false); if (clean) return clean; try { if (Array.isArray(sel) && sel.length) return cleanNode(sel[sel.length - 1], false); if (isObj(sel)) return cleanNode(sel.leaf || sel.node, false) || (Array.isArray(sel.nodes) && sel.nodes.length ? cleanNode(sel.nodes[sel.nodes.length - 1], false) : null); } catch (_) {} return null; }
function factCapsule(items, total) { const clean = cleanListings(items); const safeTotal = safeInt(total) || clean.length; let raw = null; try { raw = rawFactCapsule(clean, safeTotal); } catch (_) { raw = null; } if (isObj(raw)) return cleanCapsule(raw, safeTotal); const prices = clean.map((l) => safeNum(l.price)).filter((n) => n > 0).sort((a, b) => a - b); const dates = clean.map((l) => l.created_at || l.updated_at).filter(Boolean).sort(); return cleanCapsule({ count: safeTotal, sampleSize: clean.length, pricedCount: prices.length, priceMin: prices.length ? prices[0] : null, priceMax: prices.length ? prices[prices.length - 1] : null, priceMedian: prices.length ? prices[Math.floor(prices.length / 2)] : null, currency: clean.length ? clean[0].currency : "", updatedAt: dates.length ? dates[dates.length - 1] : null }, safeTotal); }
function landingGate(kind, capsule) { let raw = null; try { raw = rawLandingGate(safeKindValue(kind), cleanCapsule(capsule)); } catch (_) { raw = null; } const gate = cleanGate(raw); if (!isObj(raw)) gate.indexable = false; return gate; }
function landingFromEndpoint(data) { let raw = null; try { raw = rawLandingFromEndpoint(data); } catch (_) { raw = null; } return cleanLanding(raw); }
function fillTemplate(template, values) { const tpl = safeStr(template, 2000); const vals = {}; if (isObj(values)) for (const k of Object.keys(values).slice(0, 20)) { if (!/^[A-Za-z0-9_]{1,32}$/.test(k) || isBadKey(k)) continue; try { const v = values[k]; vals[k] = typeof v === "number" && Number.isFinite(v) ? String(v) : safeStr(v, 500); } catch (_) { vals[k] = ""; } } try { const r = rawFillTemplate(tpl, vals); if (typeof r === "string") return safeStr(r, 2000); } catch (_) {} return safeStr(tpl.replace(/\{([A-Za-z0-9_]+)\}/g, (m, k) => (k in vals ? vals[k] : m)), 2000); }
function catalogSlug(v) { const input = safeStr(v, 200); let raw = ""; try { raw = rawCatalogSlug(input); } catch (_) { raw = ""; } const fromRaw = safeKey(typeof raw === "string" ? raw.toLowerCase() : ""); if (fromRaw) return fromRaw; const derived = input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64); return safeKey(derived); }
function entryBySlug(entries, slug) { const clean = cleanEntries(entries); const s = safeParam(slug); let raw = null; try { raw = rawEntryBySlug(clean, s); } catch (_) { raw = null; } const fromRaw = cleanEntry(raw); if (fromRaw) return fromRaw; if (!s) return null; const target = catalogSlug(s); return clean.find((e) => e.key === s || e.slug === s || catalogSlug(e.key) === target || catalogSlug(e.label || e.name) === target) || null; }
function listingPageState(data, opts) { let raw = null; try { raw = rawListingPageState(data, opts); } catch (_) { raw = null; } if (!isObj(raw)) { let items = []; try { items = cleanListings(isObj(data) ? (data.items || data.results || data.listings) : []); } catch (_) { items = []; } return { items, nextCursor: null, hasMore: false }; } let items = []; try { items = cleanListings(raw.items); } catch (_) { items = []; } let nextCursor = null, hasMore = false; try { nextCursor = safeCursor(raw.nextCursor); } catch (_) {} try { hasMore = raw.hasMore === true; } catch (_) {} return { items, nextCursor, hasMore }; }
function nextListingPageParams(opts) { const o = isObj(opts) ? opts : {}; let raw = {}; try { raw = rawNextListingPageParams({ cursor: safeCursor(o.cursor), page: safeInt(o.page, 10000) || 1, sort: o.sort === "newest" ? "newest" : "newest", limit: Math.min(safeInt(o.limit, 100) || 20, 20) }); } catch (_) { raw = {}; } const out = {}; try { if (isObj(raw)) { const cursor = safeCursor(raw.cursor); if (cursor) out.cursor = cursor; const page = safeInt(raw.page, 10000); if (page > 0) out.page = page; const limit = safeInt(raw.limit, 100); if (limit > 0) out.limit = limit; } } catch (_) {} if (!out.cursor && !out.page) { const c = safeCursor(o.cursor); if (c) out.cursor = c; else out.page = (safeInt(o.page, 10000) || 1) + 1; } return out; }
function appendUniqueById(prev, next) { const base = cleanListings(prev); const incoming = cleanListings(next); let merged = null; try { merged = rawAppendUniqueById(base, incoming); } catch (_) { merged = null; } const cleaned = cleanListings(merged); if (cleaned.length) return cleaned.slice(0, 500); const seen = new Set(base.map((x) => x.id)); return [...base, ...incoming.filter((x) => !seen.has(x.id))].slice(0, 500); }

/**
 * S3 intent landing pages (plan §5.9) — the human twin of the bot
 * landing surfaces: same URLs, same live facts, same quality gate,
 * so there is no cloaking gap between what crawlers index and what
 * people see.
 *
 * Routes (App.js):
 *   city             /city/:slug
 *   city-category    /city/:slug/:categoryKey        (slug = location node id)
 *   make-model       /model/:category/:brand/:model?country_code=CC
 *   city-make-model  /city/:slug/model/:category/:brand/:model
 *   jobs-segment     /jobs/:sector?country_code=CC    (sector = jobs subcategory)
 *   jobs-city        /city/:slug/jobs/:sector
 *
 * Gate verdict, fact capsule, canonical, hreflang alternates and
 * indexable sibling links come from GET /api/seo/landing — the same
 * query/capsule/gate the bot HTML uses (env-retuned thresholds
 * included). If that endpoint is unreachable the page falls back to
 * the local mirror in lib/intentFacts and stays noindex
 * (fail-closed: never indexable on a verdict the bot might reject).
 * The listing grid itself uses the existing listings API filters in
 * the endpoint-resolved country scope. Lazy-loaded from App.js:
 * nothing here ships in the entry bundle.
 */
const PAGE_SIZE = Math.min(safeInt(LISTINGS_PAGE_LIMIT, 100) || 20, 20); // backend hard-caps /listings at 20
const LINK_CAP = 60;
const enc = encodeURIComponent;
const humanize = (key) => safeStr(key, 200).replace(/[-_]+/g, " ").trim();
const entryLabel = (entry, fallbackKey) => {
    try {
        if (isObj(entry)) return safeStr(entry.label, 300) || safeStr(entry.label_ar, 300) || safeStr(entry.name, 300) || humanize(fallbackKey);
    } catch (_) {}
    return humanize(fallbackKey);
};

export default function IntentLandingPage(props) {
    const kind = safeKindValue((() => { try { return isObj(props) ? props.kind : undefined; } catch (_) { return undefined; } })());
    const safeKind = kind;
    const params = useSafeParams();
    const { slug, brand, model, sector } = params;
    const safeSlug = slug;
    const safeBrand = brand;
    const safeModel = model;
    const safeSector = sector;
    const rawCategory = params.categoryKey || (safeKind.startsWith("jobs") ? "jobs" : "");
    const categoryKey = safeKey(rawCategory).toLowerCase();
    const safeCategoryKey = categoryKey;
    const [searchParams] = useSafeSearchParams();
    // Country pinned by the URL (bot/sitemap links) wins over the
    // visitor's stored country, exactly like category hubs. A city
    // node's own country outranks both (isolation authority).
    const pinnedCountry = safeCountry(searchParams.get("country_code"));
    const safePinnedCountry = pinnedCountry;
    const { tr, pickName, lang } = useI18n();
    const safeLanguage = lang;
    const { country } = useCountry();
    const safeCountryCode = country;

    const [categories, setCategories] = useState([]);
    const [cityNode, setCityNode] = useState(null);
    const [cityCountry, setCityCountry] = useState("");
    const [brands, setBrands] = useState([]);
    const [models, setModels] = useState([]);
    const [siblingCities, setSiblingCities] = useState([]);
    const [listings, setListings] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [nextCursor, setNextCursor] = useState(null);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const feedGenRef = useRef(0);
    const loadMoreInflightRef = useRef(false);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [reloadTick, setReloadTick] = useState(0);
    // Landing endpoint state: null = loading, false = failed
    // (fail-closed fallback), object = normalized payload.
    const [landing, setLanding] = useState(null);

    const safeCategories = cleanCategories(categories);
    const safeCityNode = cleanNode(cityNode, false);
    const safeCityCountry = safeCountry(cityCountry);
    const safeBrands = cleanEntries(brands);
    const safeModels = cleanEntries(models);
    const safeSiblingCities = cleanNodes(siblingCities);
    const safeListings = cleanListings(listings);
    const safeTotal = safeInt(total) || safeListings.length;
    const safePage = Math.min(safeInt(page, 10000) || 1, 10000);
    const safeNextCursor = safeCursor(nextCursor);
    const safeHasMore = hasMore === true;
    const safeLoadingMore = loadingMore === true;
    const safeLoading = loading === true;
    const safeLoadError = loadError === true;
    const safeReloadTick = safeInt(reloadTick, 1000000);
    const safeLanding = isObj(landing) ? cleanLanding(landing) : (landing === false ? false : null);
    const safeLandingState = safeLanding === null ? "null" : (safeLanding === false ? "false" : "obj");
    const hasCity = ["city", "city-category", "city-make-model", "jobs-city"].includes(safeKind);
    const hasModel = safeKind === "make-model" || safeKind === "city-make-model";
    const isJobs = safeKind.startsWith("jobs");

    // Category names arrive dialect-scoped from the backend (EG/SA labels
    // differ); the H1 templates below are the local-intent phrasing.
    useEffect(() => {
        let cancelled = false;
        safeApiGet("/meta/categories", { params: langParams(lang, { view: "summary" }) })
            .then((res) => { if (!cancelled) setCategories(cleanCategories(Array.isArray(dataOf(res)) ? dataOf(res) : dataOf(res)?.items)); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [lang, country]);

    useEffect(() => {
        if (!hasCity || !slug) return undefined;
        let cancelled = false;
        safeApiGet(`/locations/path/${enc(slug.toLowerCase())}`, { params: langParams(lang) })
            .then((res) => {
                if (cancelled) return;
                const leaf = selectionLeaf(selectionFromPath(dataOf(res)));
                const cleanLeaf = cleanNode(leaf, false);
                setCityNode(cleanLeaf);
                setCityCountry(cleanLeaf ? safeCountry(cleanLeaf.country) : "");
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [hasCity, slug, lang]);

    // The landing-data endpoint: gate/capsule/canonical/hreflang.
    useEffect(() => {
        let cancelled = false;
        setLanding(null);
        const p = { type: safeKind };
        if (hasCity && slug) p.city_id = slug.toLowerCase();
        if (categoryKey) p.category = categoryKey;
        if (hasModel) { if (safeParam(brand)) p.brand = safeParam(brand); if (safeParam(model)) p.model = safeParam(model); }
        if (isJobs && safeParam(sector)) p.sector = safeParam(sector);
        if (!hasCity && pinnedCountry) p.country_code = pinnedCountry;
        safeApiGet("/seo/landing", { params: p })
            .then((res) => {
                if (!cancelled) setLanding(landingFromEndpoint(dataOf(res)) || false);
            })
            .catch(() => { if (!cancelled) setLanding(false); });
        return () => { cancelled = true; };
    }, [safeKind, hasCity, slug, categoryKey, hasModel, brand, model,
        isJobs, sector, pinnedCountry, reloadTick]);

    const [catalogLoaded, setCatalogLoaded] = useState(false);
    const safeCatalogLoaded = catalogLoaded === true;
    useEffect(() => {
        if (!hasModel || !categoryKey) return undefined;
        let cancelled = false;
        safeApiGet(`/meta/catalog/${enc(categoryKey)}`, { params: langParams(lang) })
            .then((res) => { if (!cancelled) setBrands(cleanEntries(entriesOf(dataOf(res)))); })
            .catch(() => {})
            .finally(() => { if (!cancelled) setCatalogLoaded(true); });
        return () => { cancelled = true; };
    }, [hasModel, categoryKey, lang]);

    // URL segments are catalog slugs; listings store stable keys. The
    // endpoint's resolved catalog names win when available.
    const brandEntry = entryBySlug(safeBrands, brand);
    const brandKey = safeParam(safeLanding && safeLanding.labels ? safeLanding.labels.brand : "")
        || safeParam(brandEntry ? brandEntry.key : "") || safeParam(brand);
    const safeBrandKey = brandKey;
    useEffect(() => {
        if (!hasModel || !safeCatalogLoaded || !categoryKey) return undefined;
        let cancelled = false;
        safeApiGet(`/meta/catalog/${enc(categoryKey)}`, { params: langParams(lang, { brand: brandKey }) })
            .then((res) => { if (!cancelled) setModels(cleanEntries(entriesOf(dataOf(res)))); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [hasModel, safeCatalogLoaded, categoryKey, brandKey, lang]);
    const modelEntry = entryBySlug(safeModels, model);
    const modelKey = safeParam(safeLanding && safeLanding.labels ? safeLanding.labels.model : "")
        || safeParam(modelEntry ? modelEntry.key : "") || safeParam(model);
    const safeModelKey = modelKey;
    const sectorKey = safeParam(safeLanding && safeLanding.labels ? safeLanding.labels.sector_key : "")
        || safeKey(sector).toLowerCase();
    const safeSectorKey = sectorKey;

    // Effective country scope: endpoint-resolved (city node / pinned /
    // geo) first, then the city node's, then pinned/visitor. For city
    // pages the visitor's country must never scope the grid — a
    // Riyadh page viewed from Egypt is still the Saudi market.
    const effectiveCountry = (hasCity ? safeCityCountry : "")
        || safeCountry(safeLanding ? safeLanding.countryCode : "")
        || (hasCity ? "" : (pinnedCountry || country || ""));
    const safeEffectiveCountry = effectiveCountry;
    const effectiveCityId = (hasCity && slug ? slug.toLowerCase() : "")
        || (safeLanding ? safeId(safeLanding.cityId) : null)
        || (slug ? slug.toLowerCase() : "");
    const safeEffectiveCityId = effectiveCityId;

    // Sibling cities for fallback cross-links; needs a country scope.
    const linkCountry = safeCountry(effectiveCountry || pinnedCountry || country || "");
    useEffect(() => {
        if (!linkCountry) { setSiblingCities([]); return undefined; }
        let cancelled = false;
        safeApiGet("/locations/children", {
            params: langParams(lang, { country: linkCountry, level: "adm2", limit: 50 }),
        }).then((res) => {
            if (!cancelled) setSiblingCities(cleanNodes(dataOf(res)));
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [linkCountry, lang]);

    const listingParams = useCallback((paging = {}) => {
        const p = { limit: PAGE_SIZE, sort: "newest" };
        if (isObj(paging)) {
            try { const c = safeCursor(paging.cursor); if (c) p.cursor = c; } catch (_) {}
            try { const pg = safeInt(paging.page, 10000); if (pg > 0) p.page = pg; } catch (_) {}
        }
        if (categoryKey) p.category = categoryKey;
        if (effectiveCountry) p.country_code = effectiveCountry;
        if (hasCity && safeId(effectiveCityId)) p.location_id = safeId(effectiveCityId);
        if (isJobs && safeParam(sectorKey)) p.subcategory = safeParam(sectorKey);
        if (hasModel) {
            if (safeParam(brandKey)) p["cf[brand]"] = safeParam(brandKey);
            if (safeParam(modelKey)) p["cf[model]"] = safeParam(modelKey);
        }
        return p;
    }, [categoryKey, effectiveCountry, hasCity, effectiveCityId,
        isJobs, sectorKey, hasModel, brandKey, modelKey]);

    useEffect(() => {
        // Wait for slug->key resolution and (on city pages) the city
        // country, so the first listings query is the real one. If
        // both the endpoint and the city lookup failed, fetch anyway
        // and render the honest empty/error state.
        if (hasModel && !safeCatalogLoaded && safeLandingState !== "obj") return undefined;
        if (hasCity && !effectiveCountry && safeLandingState === "null") return undefined;
        let cancelled = false;
        setLoading(true);
        setLoadError(false);
        setPage(1);
        setNextCursor(null);
        setHasMore(false);
        feedGenRef.current += 1;
        safeApiGet("/listings", { params: listingParams() })
            .then((res) => {
                if (cancelled) return;
                const data = dataOf(res);
                const first = listingPageState(data, { limit: PAGE_SIZE });
                setListings(first.items);
                setNextCursor(first.nextCursor);
                setHasMore(first.hasMore);
                setTotal(totalOf(data, first.items.length));
            })
            .catch(() => { if (!cancelled) setLoadError(true); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [listingParams, safeReloadTick, hasModel, safeCatalogLoaded, hasCity,
        effectiveCountry, safeLandingState]);

    const loadMore = () => {
        if (safeLoadingMore || !safeHasMore || loadMoreInflightRef.current) return;
        loadMoreInflightRef.current = true;
        setLoadingMore(true);
        const gen = feedGenRef.current;
        const usedCursor = safeNextCursor;
        const paging = nextListingPageParams(
            { cursor: usedCursor, page: safePage, sort: "newest", limit: PAGE_SIZE });
        safeApiGet("/listings", { params: listingParams(paging) })
            .then((res) => {
                if (gen !== feedGenRef.current) return;
                const next = listingPageState(dataOf(res),
                    { limit: PAGE_SIZE, loaded: safeListings.length });
                setListings((prev) => appendUniqueById(prev, next.items));
                setPage(Math.min(safePage + 1, 10000));
                setNextCursor(next.nextCursor);
                setHasMore(next.hasMore);
            })
            .catch(() => {
                if (gen !== feedGenRef.current) return;
                if (usedCursor) setNextCursor(null); // offset fallback on retry
                setLoadError(true);
            })
            .finally(() => { loadMoreInflightRef.current = false; setLoadingMore(false); });
    };

    const category = safeCategories.find((c) => c.key === categoryKey);
    const categoryName = category ? (pickName(category) || humanize(categoryKey)) : humanize(categoryKey);
    const safeCategoryName = safeStr(categoryName, 300);
    const cityName = safeCityNode ? nodeLabel(safeCityNode, lang)
        : safeStr(safeLanding && safeLanding.labels ? safeLanding.labels.city : "", 300);
    const safeCityName = safeStr(cityName, 300);
    const brandLabel = safeStr(safeLanding && safeLanding.labels ? safeLanding.labels.brand : "", 300) || entryLabel(brandEntry, brand);
    const safeBrandLabel = safeStr(brandLabel, 300);
    const modelLabel = safeStr(safeLanding && safeLanding.labels ? safeLanding.labels.model : "", 300) || entryLabel(modelEntry, model);
    const safeModelLabel = safeStr(modelLabel, 300);
    const jobsCategory = safeCategories.find((c) => c.key === "jobs");
    const sectorEntry = ((jobsCategory && jobsCategory.subcategories) || []).find((s) => s.key === sectorKey);
    const sectorLabel = sectorEntry
        ? (safeStr(sectorEntry.label, 300) || pickName(sectorEntry) || humanize(sector))
        : (safeStr(safeLanding && safeLanding.labels ? safeLanding.labels.sector : "", 300) || humanize(sector));
    const safeSectorLabel = safeStr(sectorLabel, 300);

    const localHeading = useMemo(() => {
        if (safeKind === "city") return fillTemplate(tr("إعلانات {city}"), { city: safeCityName });
        if (safeKind === "jobs-segment") return fillTemplate(tr("وظائف {sector}"), { sector: safeSectorLabel });
        if (safeKind === "jobs-city") return fillTemplate(tr("وظائف {sector} في {city}"), { sector: safeSectorLabel, city: safeCityName });
        if (safeKind === "make-model") return fillTemplate(tr("{brand} {model} للبيع"), { brand: safeBrandLabel, model: safeModelLabel });
        if (safeKind === "city-make-model") return fillTemplate(tr("{brand} {model} للبيع في {city}"), { brand: safeBrandLabel, model: safeModelLabel, city: safeCityName });
        if (categoryKey === "jobs" || categoryKey === "services") {
            return fillTemplate(tr("{name} في {city}"), { name: safeCategoryName, city: safeCityName });
        }
        return fillTemplate(tr("{name} للبيع في {city}"), { name: safeCategoryName, city: safeCityName });
    }, [safeKind, categoryKey, safeCategoryName, safeCityName, safeBrandLabel, safeModelLabel, safeSectorLabel, tr]);
    // Arabic H1/title exactly as the bot page (dialect heading from
    // the endpoint); other languages keep the localized template.
    const heading = (lang === "ar" && safeLanding && safeLanding.labels && safeLanding.labels.heading)
        ? safeLanding.labels.heading : localHeading;
    const safeHeading = safeStr(heading, 500);

    const localCanonicalPath = useMemo(() => {
        const cc = pinnedCountry ? `?country_code=${enc(pinnedCountry)}` : "";
        const cityId = enc(effectiveCityId || slug || "");
        if (safeKind === "city") return `/city/${cityId}`;
        if (safeKind === "jobs-segment") return `/jobs/${enc(sectorKey)}${cc}`;
        if (safeKind === "jobs-city") return `/city/${cityId}/jobs/${enc(sectorKey)}`;
        if (safeKind === "make-model") {
            return `/model/${enc(categoryKey)}/${enc(catalogSlug(brand))}/${enc(catalogSlug(model))}${cc}`;
        }
        if (safeKind === "city-make-model") {
            return `/city/${cityId}/model/${enc(categoryKey)}/${enc(catalogSlug(brand))}/${enc(catalogSlug(model))}`;
        }
        return `/city/${cityId}/${enc(categoryKey)}`;
    }, [safeKind, slug, effectiveCityId, categoryKey, brand, model,
        sectorKey, pinnedCountry]);
    const canonicalPath = safeInternalPath(safeLanding ? safeLanding.canonicalPath : "") || safeInternalPath(localCanonicalPath) || "/";
    const safeCanonicalPath = canonicalPath;

    // Capsule + gate: endpoint truth, else fail-closed local mirror.
    const localCapsule = useMemo(
        () => factCapsule(safeListings.slice(0, PAGE_SIZE), safeTotal),
        [safeListings, safeTotal]);
    const capsule = safeLanding ? {
        count: safeLanding.count,
        sampleSize: safeLanding.sampleSize,
        pricedCount: safeLanding.pricedCount,
        priceMin: safeLanding.priceMin,
        priceMax: safeLanding.priceMax,
        priceMedian: safeLanding.priceMedian,
        currency: safeLanding.currency,
        updatedAt: safeLanding.updatedAt,
        statsKind: safeLanding.statsKind,
        sampleTruncated: safeLanding.sampleTruncated,
    } : { ...localCapsule, statsKind: isJobs ? null : "price",
          sampleTruncated: safeInt(localCapsule.count) > safeInt(localCapsule.sampleSize) };
    const safeCapsule = cleanCapsule(capsule, safeTotal);
    const gate = safeLanding ? safeLanding.gate : landingGate(safeKind, localCapsule);
    const safeGate = cleanGate(gate);
    const indexable = Boolean(safeLanding && safeGate.indexable === true && !safeLoading && !safeLoadError);
    const safeIndexable = indexable;
    const fmt = (n) => { try { return safeNum(n).toLocaleString(lang === "ar" ? "ar-EG" : "en-US"); } catch (_) { return String(safeInt(n)); } };
    const updatedLabel = (() => {
        const iso = safeDateTime(safeCapsule.updatedAt);
        if (!iso) return "";
        try {
            return new Intl.DateTimeFormat(lang === "ar" ? "ar-EG" : "en-GB",
                { year: "numeric", month: "long", day: "numeric" })
                .format(new Date(iso));
        } catch (_) { return ""; }
    })();
    const safeUpdatedLabel = safeStr(updatedLabel, 200);

    const description = (lang === "ar" && safeLanding && safeLanding.capsuleTextAr)
        ? safeLanding.capsuleTextAr
        : isJobs
            ? fillTemplate(tr("أحدث وظائف {name} مع تفاصيل الشركات ومواعيد التقديم المحدثة."), { name: safeHeading })
            : fillTemplate(tr("أحدث إعلانات {name} مع الصور والأسعار الحالية وروابط الإعلانات ذات الصلة."), { name: safeHeading });

    const safeDescription = safeStr(description, 1000);

    // Hreflang: only indexable equivalents from the endpoint; a thin
    // page emits x-default only, exactly like the bot HTML.
    const cleanedAlternates = (safeIndexable && safeLanding)
        ? cleanAlternates(safeLanding.alternates) : [];
    const alternates = cleanedAlternates.length
        ? cleanedAlternates
        : [{ lang: "x-default", path: safeCanonicalPath }];
    const safeAlternates = alternates;

    const origin = safeOrigin();
    const itemListLd = safeListings.length ? [{
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: safeHeading,
        numberOfItems: safeInt(safeCapsule.count),
        itemListElement: safeListings.slice(0, 20).map((l, i) => ({
            "@type": "ListItem",
            position: i + 1,
            name: safeStr(l.title, 500),
            url: `${origin}/listing/${enc(safeKey(l.slug) || l.id)}`,
        })),
    }] : undefined;
    const safeItemListLd = itemListLd;

    const cityLink = (node, suffix) => {
        const id = node ? safeId(node.id) : null;
        const suf = typeof suffix === "string" && (suffix === "" || safeInternalPath(suffix)) ? suffix : "";
        return id ? `/city/${enc(id)}${suf}` : "/";
    };
    const otherCities = safeSiblingCities
        .filter((n) => String(n.id) !== String(effectiveCityId)).slice(0, 12);
    const safeOtherCities = otherCities;
    const linkCls = "inline-flex items-center rounded-full bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-xs sm:text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)] hover:text-[var(--primary-text)] transition-colors";

    const linkSection = (title, links) => {
        const safeTitle = safeStr(title, 300);
        const safeLinks = cleanLinks(links);
        return safeLinks.length > 0 && (
        <nav aria-label={safeTitle} className="mt-6">
            <h2 className="font-arabic font-black text-base sm:text-lg text-[var(--text)] mb-2">{safeTitle}</h2>
            <div className="flex flex-wrap gap-2">
                {safeLinks.slice(0, LINK_CAP).map((l) => (
                    <Link key={l.href} to={l.href} className={linkCls}>{l.label}</Link>
                ))}
            </div>
        </nav>
        );
    };

    // Sibling links: indexable children from the endpoint when it
    // answered (orphan prevention without thin links); local
    // derivation only as the endpoint-down fallback.
    const fallbackCategoryLinks = hasCity && effectiveCityId && safeKind !== "city" && !isJobs
        ? safeCategories.filter((c) => c.key !== categoryKey).slice(0, 12)
            .map((c) => ({ href: `/city/${enc(effectiveCityId)}/${enc(c.key)}`, label: pickName(c) }))
        : safeKind === "city" && effectiveCityId
            ? safeCategories.slice(0, 12)
                .map((c) => ({ href: `/city/${enc(effectiveCityId)}/${enc(c.key)}`, label: pickName(c) }))
            : [];
    const fallbackCityLinks = safeKind === "city-category"
        ? otherCities.map((n) => ({ href: cityLink(n, `/${enc(categoryKey)}`), label: nodeLabel(n, lang) }))
        : safeKind === "city-make-model"
            ? otherCities.map((n) => ({ href: cityLink(n, `/model/${enc(categoryKey)}/${enc(catalogSlug(brand))}/${enc(catalogSlug(model))}`), label: nodeLabel(n, lang) }))
            : safeKind === "jobs-city"
                ? otherCities.map((n) => ({ href: cityLink(n, `/jobs/${enc(sectorKey)}`), label: nodeLabel(n, lang) }))
                : safeKind === "make-model"
                    ? safeSiblingCities.slice(0, 12).map((n) => ({ href: cityLink(n, `/model/${enc(categoryKey)}/${enc(catalogSlug(brand))}/${enc(catalogSlug(model))}`), label: nodeLabel(n, lang) }))
                    : safeKind === "jobs-segment"
                        ? safeSiblingCities.slice(0, 12).map((n) => ({ href: cityLink(n, `/jobs/${enc(sectorKey)}`), label: nodeLabel(n, lang) }))
                        : otherCities.map((n) => ({ href: cityLink(n, ""), label: nodeLabel(n, lang) }));
    const fallbackModelLinks = hasModel && catalogSlug(brand)
        ? safeModels.filter((m) => !modelEntry || m.key !== modelEntry.key).slice(0, 16)
            .map((m) => {
                const mSlug = catalogSlug(m.label || m.name || m.key);
                const cc = !hasCity && pinnedCountry ? `?country_code=${enc(pinnedCountry)}` : "";
                return {
                    href: hasCity
                        ? `/city/${enc(effectiveCityId)}/model/${enc(categoryKey)}/${enc(catalogSlug(brand))}/${enc(mSlug)}`
                        : `/model/${enc(categoryKey)}/${enc(catalogSlug(brand))}/${enc(mSlug)}${cc}`,
                    label: entryLabel(m, m.key),
                };
            }).filter((l) => safeInternalPath(l.href))
        : [];
    const fallbackSectorLinks = isJobs
        ? ((jobsCategory && jobsCategory.subcategories) || []).filter((s) => s.key !== sectorKey).slice(0, 16)
            .map((s) => ({
                href: hasCity
                    ? `/city/${enc(effectiveCityId)}/jobs/${enc(s.key)}`
                    : `/jobs/${enc(s.key)}${pinnedCountry ? `?country_code=${enc(pinnedCountry)}` : ""}`,
                label: safeStr(s.label, 300) || pickName(s),
            })).filter((l) => safeInternalPath(l.href))
        : [];
    const siblingCategoryLinks = cleanLinks(safeLanding ? safeLanding.siblings.categories : fallbackCategoryLinks);
    const siblingCityLinks = cleanLinks(safeLanding ? safeLanding.siblings.cities : fallbackCityLinks);
    const siblingModelLinks = cleanLinks(safeLanding ? safeLanding.siblings.models : fallbackModelLinks);
    const siblingSectorLinks = cleanLinks(safeLanding ? safeLanding.siblings.sectors : fallbackSectorLinks);
    const safeSiblingCategoryLinks = siblingCategoryLinks;
    const safeSiblingCityLinks = siblingCityLinks;
    const safeSiblingModelLinks = siblingModelLinks;
    const safeSiblingSectorLinks = siblingSectorLinks;

    const isSalary = safeCapsule.statsKind === "salary";
    const safeIsSalary = isSalary;
    const medianLabel = isSalary ? tr("الراتب الوسيط") : tr("السعر الوسيط");
    const rangeLabel = isSalary ? tr("نطاق الراتب") : tr("نطاق الأسعار");
    const gridEmptyButCounted = !safeLoading && !safeLoadError
        && safeListings.length === 0 && safeInt(safeCapsule.count) > 0;

    return (
        <>
            <PageSEO
                title={safeHeading}
                description={safeDescription}
                path={safeCanonicalPath}
                lang={lang}
                noindex={!safeIndexable}
                alternates={safeAlternates}
                jsonLd={safeItemListLd}
            />
            <main className="max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6" data-testid={`intent-${safeKind}`}>
                <nav aria-label={tr("مسار التنقل")} className="flex flex-wrap items-center gap-1.5 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)] mb-3">
                    <Link to="/" className="hover:text-[var(--primary-text)]">{tr("الرئيسية")}</Link>
                    {categoryKey && (<>
                        <span aria-hidden="true">/</span>
                        <Link
                            to={`/category/${enc(categoryKey)}${effectiveCountry ? `?country_code=${enc(effectiveCountry)}` : ""}`}
                            className="hover:text-[var(--primary-text)]">{safeCategoryName}</Link>
                    </>)}
                    {hasCity && safeCityName && safeKind !== "city" && (<>
                        <span aria-hidden="true">/</span>
                        <Link to={`/city/${enc(effectiveCityId)}`} className="hover:text-[var(--primary-text)]">{safeCityName}</Link>
                    </>)}
                    <span aria-hidden="true">/</span>
                    <span className="text-[var(--text)] font-bold">{safeHeading}</span>
                </nav>

                <h1 className="font-arabic font-black text-xl sm:text-3xl text-[var(--text)]">{safeHeading}</h1>

                {/* Live fact capsule: the same numbers the bot page quotes.
                    A reserved-height spacer while loading keeps the grid
                    from shifting when the capsule lands (CLS). */}
                {safeLoading && <div aria-hidden="true" className="mt-3 h-[52px]" />}
                {!safeLoading && !safeLoadError && (
                    <section aria-label={tr("حقائق السوق الحالية")} data-testid="intent-capsule"
                        className="mt-3 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-3 sm:p-4 flex flex-wrap gap-x-6 gap-y-2 font-arabic-body text-sm text-[var(--text)]">
                        <span><strong className="font-arabic font-black">{fmt(safeCapsule.count)}</strong> {isJobs ? tr("وظيفة حالية") : tr("إعلان حالي")}</span>
                        {safeCapsule.priceMedian != null && (
                            <span>{medianLabel}: <strong className="font-arabic font-black">{fmt(safeCapsule.priceMedian)}</strong>{safeCapsule.currency ? ` ${safeCapsule.currency}` : ""}{isSalary ? ` ${tr("شهرياً")}` : ""}</span>
                        )}
                        {safeCapsule.priceMin != null && safeCapsule.priceMax != null && safeCapsule.priceMin !== safeCapsule.priceMax && (
                            <span>{rangeLabel}: {fmt(safeCapsule.priceMin)} – {fmt(safeCapsule.priceMax)}{safeCapsule.currency ? ` ${safeCapsule.currency}` : ""}{isSalary ? ` ${tr("شهرياً")}` : ""}</span>
                        )}
                        {safeCapsule.priceMedian != null && safeCapsule.sampleTruncated && (
                            <span className="text-[var(--text-muted)]">
                                {fillTemplate(
                                    isSalary
                                        ? tr("الرواتب من أحدث {count} وظيفة")
                                        : tr("الأسعار من أحدث {count} إعلان"),
                                    { count: fmt(safeCapsule.pricedCount) })}
                            </span>
                        )}
                        {safeUpdatedLabel && (
                            <span className="text-[var(--text-muted)]">{tr("آخر تحديث")}: <time dateTime={safeCapsule.updatedAt}>{safeUpdatedLabel}</time></span>
                        )}
                        {lang === "ar" && safeLanding && safeLanding.capsuleTextAr && (
                            <p className="w-full text-[var(--text-muted)]">{safeLanding.capsuleTextAr}</p>
                        )}
                    </section>
                )}

                <div className="mt-4">
                    {safeLoading ? (
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3" aria-busy="true">
                            {Array.from({ length: 10 }).map((_, i) => (
                                <div key={i} className="aspect-[4/3] rounded-2xl bg-[var(--surface-elevated)] animate-pulse" />
                            ))}
                        </div>
                    ) : safeLoadError || gridEmptyButCounted ? (
                        <div data-testid="intent-load-error" className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--danger)]/30">
                            <p className="text-[var(--danger)] font-arabic-body mb-4">{tr("تعذر تحميل البيانات")}</p>
                            <button type="button" data-testid="intent-retry" onClick={() => setReloadTick((t) => (safeInt(t, 1000000) % 1000000) + 1)}
                                className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">
                                {tr("إعادة المحاولة")}
                            </button>
                        </div>
                    ) : safeListings.length === 0 ? (
                        <div data-testid="intent-empty" className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--border)]">
                            <p className="text-[var(--text-muted)] font-arabic-body mb-4">
                                {fillTemplate(tr("لا توجد إعلانات مطابقة لـ{heading} حالياً."), { heading: safeHeading })}
                            </p>
                            <Link to="/post" className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">
                                {tr("انشر إعلانك مجاناً")}
                            </Link>
                        </div>
                    ) : (
                        <>
                            {safeGate.state === "thin" && (
                                <p data-testid="intent-thin" className="mb-3 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)]">
                                    {tr("الإعلانات الحالية قليلة في هذه الصفحة، وستظهر إعلانات أكثر هنا تلقائياً عند نشرها.")}
                                </p>
                            )}
                            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
                                {safeListings.map((l, i) => <ListingCard key={l.id} listing={l} compact eager={i < 4} />)}
                            </div>
                            {safeHasMore && (
                                <div className="mt-6 text-center">
                                    <button type="button" data-testid="intent-load-more" onClick={loadMore} disabled={safeLoadingMore}
                                        className="bg-[var(--surface)] border border-[var(--border)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm text-[var(--text)] hover:border-[var(--primary)]">
                                        {tr("عرض المزيد")}
                                    </button>
                                </div>
                            )}
                        </>
                    )}
                </div>

                {linkSection(fillTemplate(tr("موديلات أخرى من {brand}"), { brand: safeBrandLabel }), safeSiblingModelLinks)}
                {linkSection(tr("قطاعات وظائف أخرى"), safeSiblingSectorLinks)}
                {linkSection(
                    hasCity
                        ? fillTemplate(tr("فئات أخرى في {city}"), { city: safeCityName })
                        : tr("فئات أخرى"),
                    safeSiblingCategoryLinks)}
                {linkSection(
                    safeKind === "make-model" || safeKind === "jobs-segment"
                        ? fillTemplate(tr("{name} في مدن أخرى"), { name: safeHeading })
                        : tr("في مدن أخرى"),
                    safeSiblingCityLinks)}
            </main>
        </>
    );
}
