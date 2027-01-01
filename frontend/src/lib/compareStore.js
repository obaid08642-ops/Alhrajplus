// S15 listing compare set (2-4): guest-local, account-synced when
// signed in. One store for card/detail/similar add buttons and the
// compare page; changes broadcast so every surface stays in step.
import api from "@/lib/api";

const KEY = "shaary_compare_ids";
export const COMPARE_MAX = 4;
const listeners = new Set();

const cleanIds = (value) => {
    const rows = Array.isArray(value) ? value : [];
    const out = [];
    for (const raw of rows) {
        const id = typeof raw === "string" ? raw.trim().slice(0, 128) : "";
        if (id && !/[\s/\\?#]/.test(id) && !out.includes(id)) out.push(id);
        if (out.length >= COMPARE_MAX) break;
    }
    return out;
};

export function compareIds() {
    try {
        return cleanIds(JSON.parse(localStorage.getItem(KEY) || "[]"));
    } catch (_) {
        return [];
    }
}

function emit(ids) {
    for (const fn of listeners) {
        try { fn(ids); } catch (_) { /* one bad listener */ }
    }
}

export function setCompareIds(ids, { sync = true } = {}) {
    const clean = cleanIds(ids);
    try { localStorage.setItem(KEY, JSON.stringify(clean)); } catch (_) {}
    emit(clean);
    if (sync) {
        // Account sync is best-effort: guests keep the local set.
        api.put("/compare/set", { ids: clean }).catch(() => {});
    }
    return clean;
}

export function toggleCompareId(id) {
    const clean = cleanIds([id])[0];
    if (!clean) return { ids: compareIds(), added: false, full: false };
    const current = compareIds();
    if (current.includes(clean)) {
        return { ids: setCompareIds(current.filter((x) => x !== clean)), added: false, full: false };
    }
    if (current.length >= COMPARE_MAX) {
        return { ids: current, added: false, full: true };
    }
    return { ids: setCompareIds([...current, clean]), added: true, full: false };
}

export function onCompareChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

// On sign-in, merge local + account sets without losing either
// (account order first, local extras appended up to the cap).
export async function syncCompareFromAccount() {
    try {
        const { data } = await api.get("/compare/set");
        const account = cleanIds(data?.ids);
        const local = compareIds();
        const merged = cleanIds([...account, ...local]);
        if (merged.join(",") !== account.join(",")) {
            return setCompareIds(merged);
        }
        return setCompareIds(merged, { sync: false });
    } catch (_) {
        return compareIds();
    }
}

// Logout/account switch: drop the local set without syncing (the
// account set on the server is untouched; the next account must not
// inherit or merge this device's previous compare ids).
export function resetCompareLocal() {
    try { localStorage.removeItem(KEY); } catch (_) {}
    emit([]);
}

// Country switch purges the compare key from storage (previous-country
// listings must not ride into the new market), but in-memory listeners
// were never told, so the tray kept showing the old country's set
// until reload. Re-read storage on the country-changed broadcast.
try {
    if (typeof window !== "undefined" && window.addEventListener) {
        window.addEventListener("hp:country-changed", () => emit(compareIds()));
    }
} catch (_) { /* non-browser */ }
