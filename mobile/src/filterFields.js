// Filter-field rules for search/browse (category-brand-model-year
// link, 2027-01-01). The posting form and the search filters must
// offer the SAME classified choices with the SAME stored keys, for
// every category:
//
//   * A field the seller picks from a list while posting
//     (pickerKind) is a dropdown filter while searching, even when
//     the taxonomy did not flag it `filterable` — services shipped
//     22 picker specs with only 7 filterable fields, so most of its
//     specs could never be filtered. The backend cf[...] contract
//     matches any attrs key, so no taxonomy reseed is needed.
//   * Identity fields always lead, in posting order:
//     brand -> model -> trim -> year, compatible brand -> model ->
//     years. Everything else keeps taxonomy order.
//   * cf values expand to every stored spelling of the same choice:
//     posting stores boolean true/false (SQLite CAST reads 1/0),
//     the manual row as "other" (legacy catalogs stored "Other").
//     Sending only one spelling silently matched nothing.
import { pickerKind, cascadeParent } from "./pickerFields";

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v, cap = 64) => (typeof v === "string" ? v.trim().slice(0, cap) : "");

export const IDENTITY_FILTER_ORDER = [
    "brand", "model", "trim", "year",
    "compatible_brand", "compatible_model",
    "compatible_year_from", "compatible_year_to",
    "tire_production_year",
];

/** Whether a taxonomy field renders as a search filter. Derived
 *  fields (industry, experience_level) stay: the seller is not
 *  asked, but the derived value is stored and filterable. */
export function isFilterField(field, categoryKey) {
    if (!isRecord(field)) return false;
    if (!text(field.key)) return false;
    if (field.filterable) return true;
    return pickerKind(field, categoryKey) !== null;
}

/** Identity first (brand/model/trim/year), then taxonomy order. */
export function sortFilterFields(fields) {
    const rank = (f) => {
        const i = IDENTITY_FILTER_ORDER.indexOf(text(isRecord(f) ? f.key : ""));
        return i === -1 ? IDENTITY_FILTER_ORDER.length : i;
    };
    const order = (f) => {
        const n = Number(isRecord(f) ? f.order : NaN);
        return Number.isFinite(n) ? n : 100000;
    };
    return (Array.isArray(fields) ? fields : [])
        .map((f, i) => ({ f, i }))
        .sort((a, b) => rank(a.f) - rank(b.f)
            || order(a.f) - order(b.f) || a.i - b.i)
        .map(({ f }) => f);
}

/** Dependent filters cleared when a parent choice changes, so a
 *  model from the previous brand can never stay applied invisibly. */
export function dependentFilterKeys(fieldKey, fields, categoryKey) {
    const parent = text(fieldKey);
    if (!parent) return [];
    const out = [];
    for (const f of Array.isArray(fields) ? fields : []) {
        if (!isRecord(f)) continue;
        const cascade = cascadeParent(f, categoryKey);
        if (cascade && cascade.parentKey === parent) {
            out.push(text(f.key));
            out.push(...dependentFilterKeys(f.key, fields, categoryKey));
        }
    }
    // Year stays valid across brands; storage/color follow the model
    // in posting, so they follow it here too.
    if (parent === "brand") out.push("storage");
    if (parent === "model") out.push("storage");
    return [...new Set(out.filter((k) => k && k !== parent))];
}

/** Every stored spelling of one filter value (see header). */
export function expandFilterValue(value) {
    const v = typeof value === "boolean" ? String(value)
        : typeof value === "number" && Number.isFinite(value)
            ? String(value)
            : typeof value === "string" ? value.trim() : "";
    if (!v) return [];
    if (v === "true") return ["1", "true"];
    if (v === "false") return ["0", "false"];
    if (v.toLowerCase() === "other") return ["other", "Other"];
    return [v];
}

/** Parse a /meta/categories payload: { items: [...] } is the
 *  contract; a bare array is tolerated, anything else is empty —
 *  never a silent "no categories" from reading the envelope as
 *  the list (the search screen did exactly that). */
export function categoriesFromPayload(data) {
    if (Array.isArray(data)) return data;
    if (isRecord(data) && Array.isArray(data.items)) return data.items;
    return [];
}

const CTRL_RE = /[\u0000-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const boundOf = (raw) => {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
    if (typeof raw !== "string" || raw.length > 64) return null;
    const v = raw.trim();
    if (/^-?\d+(\.\d+)?$/.test(v)) return v;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m) return null;
    const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return dt.getUTCFullYear() === +m[1] && dt.getUTCMonth() === +m[2] - 1
        && dt.getUTCDate() === +m[3] ? v : null;
};

/** Filter state -> cf[...] query params, values expanded to every
 *  stored spelling (see expandFilterValue). */
export function cfParams(value) {
    const params = {};
    if (!isRecord(value)) return params;
    for (const key of Object.keys(value).slice(0, 100)) {
        try {
            if (!KEY_RE.test(key)) continue;
            const v = value[key];
            if (v === undefined || v === null || v === "") continue;
            if (Array.isArray(v)) {
                const seen = new Set();
                const items = [];
                for (const x of v.slice(0, 100)) {
                    for (const item of expandFilterValue(x)) {
                        const clean = item.slice(0, 128)
                            .replace(CTRL_RE, "").trim();
                        if (!clean || clean.includes(",")
                            || clean.includes("[") || clean.includes("]")
                            || seen.has(clean)) continue;
                        seen.add(clean);
                        items.push(clean);
                    }
                }
                if (items.length) params[`cf[${key}]`] = items.join(",");
            } else if (isRecord(v)) {
                let lo = boundOf(v.min);
                let hi = boundOf(v.max);
                if (lo !== null && hi !== null) {
                    const loN = Number(lo); const hiN = Number(hi);
                    if ((Number.isFinite(loN) && Number.isFinite(hiN)
                            && loN > hiN)
                        || (typeof lo === "string" && typeof hi === "string"
                            && lo.includes("-") && hi.includes("-")
                            && lo > hi)) {
                        const tmp = lo; lo = hi; hi = tmp;
                    }
                }
                if (lo !== null) params[`cf[${key}][min]`] = lo;
                if (hi !== null) params[`cf[${key}][max]`] = hi;
            } else {
                const items = expandFilterValue(v)
                    .map((item) => item.slice(0, 500).replace(CTRL_RE, ""))
                    .filter((item) => item && !item.includes(","));
                if (items.length) params[`cf[${key}]`] = items.join(",");
            }
        } catch { /* skip malformed entry */ }
    }
    return params;
}

export function activeFilterCount(value) {
    if (!isRecord(value)) return 0;
    let count = 0;
    for (const key of Object.keys(value).slice(0, 1000)) {
        try {
            const v = value[key];
            const scalarActive = (x) =>
                (typeof x === "string" && !!x.replace(CTRL_RE, "").trim())
                || (typeof x === "number" && Number.isFinite(x))
                || x === true;
            const active = Array.isArray(v)
                ? v.slice(0, 100).some(scalarActive)
                : isRecord(v)
                    ? scalarActive(v.min) || scalarActive(v.max)
                    : scalarActive(v);
            if (active) count += 1;
        } catch { /* skip malformed entry */ }
    }
    return count;
}
