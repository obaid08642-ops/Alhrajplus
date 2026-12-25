// IntentLanding slug -> stable-key resolution for mobile deep links.
// Mirrors web IntentLandingPage precedence exactly: the /seo/landing
// endpoint's resolved labels win, then the /meta/catalog entry whose
// key/slug/label slugifies to the URL segment, then the raw segment
// itself (never a fabricated key). Pure functions, no RN imports, so
// the node test can exercise them without a device.
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const badKey = (s) => s === "__proto__" || s === "constructor" || s === "prototype";

export function safeIntentParam(v) {
  if (typeof v !== "string") return "";
  const s = v.trim().slice(0, 100);
  if (!s || badKey(s) || /[/\\?#:\u0000-\u001f\u007f\s]/.test(s) || s.includes("..")) return "";
  return s;
}

export function catalogSlug(v) {
  if (typeof v !== "string") return "";
  const derived = v.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 64);
  return /^[A-Za-z0-9_-]{1,64}$/.test(derived) && !badKey(derived) ? derived : "";
}

export function entryBySlug(entries, slug) {
  const s = safeIntentParam(slug);
  if (!s || !Array.isArray(entries)) return null;
  const target = catalogSlug(s);
  for (const raw of entries.slice(0, 500)) {
    if (!isObj(raw)) continue;
    const key = safeIntentParam(typeof raw.key === "string" ? raw.key : "");
    const entrySlug = safeIntentParam(typeof raw.slug === "string" ? raw.slug : "");
    const label = typeof raw.label === "string" ? raw.label
      : (typeof raw.name === "string" ? raw.name : "");
    if (key === s || entrySlug === s ||
        (target && (catalogSlug(key) === target || catalogSlug(label) === target))) {
      return { key, slug: entrySlug, label: label.slice(0, 200) };
    }
  }
  return null;
}

// landing: /seo/landing payload (or null); brands/models: catalog
// entries arrays (or null). Returns the keys to send to /listings.
export function resolveIntentKeys({ landing, brands, models, brand, model, sector } = {}) {
  const labels = isObj(landing) && isObj(landing.labels) ? landing.labels : {};
  const brandEntry = entryBySlug(brands, brand);
  const modelEntry = entryBySlug(models, model);
  return {
    brandKey: safeIntentParam(labels.brand) ||
      (brandEntry ? brandEntry.key : "") || safeIntentParam(brand),
    modelKey: safeIntentParam(labels.model) ||
      (modelEntry ? modelEntry.key : "") || safeIntentParam(model),
    sectorKey: safeIntentParam(labels.sector_key) ||
      safeIntentParam(typeof sector === "string" ? sector.toLowerCase() : ""),
  };
}

// Heading parity with web IntentLandingPage, display names only from
// fetched sources: Arabic uses the endpoint's labels.heading exactly
// (web: lang ar + labels.heading wins); otherwise the catalog entry
// label (display form; labels.brand/model double as stable keys in
// resolveIntentKeys, so they are only the fallback), labels.sector
// and labels.city. No humanized slug is ever shown: if an intent
// param has no fetched name, return "" and the screen keeps its
// existing generic title.
const cleanLabel = (v) => (typeof v === "string"
  ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) : "");

export function intentHeading({ landing, brands, models, brand, model, sector, lang } = {}) {
  const labels = isObj(landing) && isObj(landing.labels) ? landing.labels : {};
  const endpointHeading = cleanLabel(labels.heading);
  if (lang === "ar" && endpointHeading) return endpointHeading;
  const entryLabel = (entries, slug) => {
    const entry = entryBySlug(entries, slug);
    return entry ? cleanLabel(entry.label) : "";
  };
  const brandLabel = entryLabel(brands, brand) || cleanLabel(labels.brand);
  const modelLabel = entryLabel(models, model) || cleanLabel(labels.model);
  const sectorLabel = cleanLabel(labels.sector);
  const cityLabel = cleanLabel(labels.city);
  if (safeIntentParam(brand) && !brandLabel) return "";
  if (safeIntentParam(model) && !modelLabel) return "";
  if (safeIntentParam(sector) && !sectorLabel) return "";
  const parts = [brandLabel, modelLabel, sectorLabel].filter(Boolean);
  if (!parts.length) return cityLabel;
  return cityLabel ? `${parts.join(" ")} · ${cityLabel}` : parts.join(" ");
}
