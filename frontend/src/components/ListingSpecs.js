import { resolveFieldVariant } from "@/components/TaxonomyFields";

/**
 * Listing spec table (Phase 1 slice 1H).
 *
 * Renders custom_fields as labeled rows from the taxonomy definition
 * served by /meta/categories (already localized + dialect-scoped to the
 * listing's country by the detail page fetch). Stable keys and legacy
 * Arabic stored values both resolve; unknown legacy keys are shown
 * humanely, never dropped; system keys are not specs. Mirrors the
 * backend listing_spec_rows used for SEO bot HTML / JSON-LD.
 */

const SKIP_KEYS = new Set([
    "model_3d_url", "end_time", "auction_end_at", "bid_increment",
    "current_bid", "is_auction", "is_story", "buy_now_price",
    "reserve_price", "price_mode",
]);

const LEGACY_KEY_FALLBACKS = {
    brand: ["car_brand", "phone_brand", "make"],
    model: ["car_model", "phone_model"],
    trim: ["car_trim"],
    year: ["car_year"],
    storage: ["phone_storage"],
    color: ["phone_color"],
    employment_type: ["job_type"],
    education: ["education_level"],
    industry: ["field"],
    area_m2: ["area"],
    deal_type: ["listing_type", "rental_or_sale"],
    furnished: ["furnishing"],
};

const isEmpty = (v) => v === undefined || v === null || v === "" || v === false
    || (Array.isArray(v) && !v.length);

export function buildSpecRows(category, subcategory, customFields, lang) {
    const cf = customFields || {};
    const rows = [];
    const seen = new Set();
    const emit = (key, label, raw, field) => {
        if (isEmpty(raw)) return;
        const detail = field?.options_detail || [];
        const nameOf = (v) => {
            const hit = detail.find((d) => String(d.key) === String(v)
                || d.label_ar === v || d.label === v);
            return hit ? (hit.label || hit.label_ar || String(v)) : String(v);
        };
        let parts = (Array.isArray(raw) ? raw : [raw]).map(nameOf).filter(Boolean);
        const other = cf[`${key}_other`];
        if (other && String(other).trim()) {
            parts = parts.filter((p) => p !== "آخر" && p !== "Other"); // i18n-data: stored option label match
            if (!parts.includes(String(other).trim())) parts.push(String(other).trim());
        }
        if (parts.length) {
            rows.push({ key, label, value: parts.join(lang === "ar" ? "، " : ", ") }); // i18n-data: list separator
        }
    };

    const fields = (category?.fields || [])
        .map((f) => resolveFieldVariant(f, subcategory))
        .sort((a, b) => {
            const rank = (f) => (!f.subcategories?.length
                || (subcategory && f.subcategories.includes(subcategory)) ? 0 : 1);
            return rank(a) - rank(b);
        });
    for (const field of fields) {
        if (seen.has(field.key)) continue;
        seen.add(field.key);
        let raw = cf[field.key];
        if (isEmpty(raw)) {
            for (const legacy of LEGACY_KEY_FALLBACKS[field.key] || []) {
                if (!isEmpty(cf[legacy])) { raw = cf[legacy]; seen.add(legacy); break; }
            }
        }
        emit(field.key, field.label || field.label_ar || field.key, raw, field);
    }
    Object.keys(cf).sort().forEach((key) => {
        if (seen.has(key) || SKIP_KEYS.has(key) || key.endsWith("_other")) return;
        seen.add(key);
        emit(key, key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()), cf[key]);
    });
    return rows;
}

export default function ListingSpecs({ category, subcategory, customFields, lang, title }) {
    const rows = buildSpecRows(category, subcategory, customFields, lang);
    if (!rows.length) return null;
    return (
        <div className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]" data-testid="listing-specs">
            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3">{title}</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 font-arabic-body">
                {rows.map((row) => (
                    <div key={row.key} className="bg-[var(--surface-elevated)] rounded-xl p-3 border border-[var(--border)]">
                        <div className="text-xs text-[var(--text-muted)] mb-1">{row.label}</div>
                        <div className="text-sm font-bold text-[var(--text)]">{row.value}</div>
                    </div>
                ))}
            </div>
        </div>
    );
}
