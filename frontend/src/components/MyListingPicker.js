import { useEffect, useState } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { rowsOfMine } from "@/lib/myListingPicker";

// Server copy is string-only by then (rowsOfMine), but unbounded: a
// huge title/status would bloat the native option list, and control /
// bidi characters could visually spoof another listing. Cap and strip
// for display only; the option value (the real id) is untouched.
const safeCopy = (v, max) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, max)
    : "");

// Picker for the seller's own listings — replaces manual listing_id
// entry in the seller-tool hubs. Manual entry stays available for
// tools that also accept another seller's listing.
export default function MyListingPicker({ value, onChange, countryCode }) {
    const [mine, setMine] = useState([]);
    // Only a real ISO-style code may reach the query string; an
    // object/array prop would serialise as "[object Object]".
    const cleanCountry = typeof countryCode === "string"
        && /^[A-Za-z]{2}$/.test(countryCode.trim())
        ? countryCode.trim() : "";
    // A <select> value is a string; a malformed object/array value
    // prop must select the placeholder, not "[object Object]".
    const cleanValue = typeof value === "string" ? value
        : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
    useEffect(() => {
        let alive = true;
        // A synchronous throw, a non-promise result, or a null response
        // must degrade to "no picker", never crash the seller tool or
        // leave an unhandled rejection behind.
        try {
            // Account surface: server scopes by account country and
            // refuses a differing browsing country (409) -- never send it.
            Promise.resolve(api.get("/listings/me/mine")).then((res) => {
                if (alive) setMine(rowsOfMine(res && typeof res === "object" ? res.data : null));
            }).catch(() => { if (alive) setMine([]); });
        } catch { if (alive) setMine([]); }
        return () => { alive = false; };
    }, [cleanCountry]);
    if (!mine.length) return null;
    return (
        <select aria-label={tr("اختر من إعلاناتك")}
            data-testid="my-listing-picker" value={cleanValue}
            onChange={(e) => { if (typeof onChange === "function") onChange(e.target.value); }}
            className="px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-sm text-[var(--text)] w-full min-h-12">
            <option value="">{tr("اختر من إعلاناتك")}</option>
            {mine.map((l) => (
                <option key={l.id} value={l.id}>
                    {safeCopy(l.title, 120) || l.id}{safeCopy(l.status, 32) ? ` · ${safeCopy(l.status, 32)}` : ""}
                </option>
            ))}
        </select>
    );
}
